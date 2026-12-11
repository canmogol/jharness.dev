package dev.jharness.cli;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.TreeMap;

import com.fasterxml.jackson.databind.JsonNode;

/**
 * {@code /reviewer} (spec 143, D-178): what the action reviewer is and how its reviews went since the session started,
 * from the session log's {@code reviewer.*} and {@code review.*} events. Pure: it reads events and sends nothing.
 */
final class ReviewerStatus {

    /** Failures from this many on get a hint, whatever their share. */
    static final int MANY_FAILURES = 3;

    JsonNode ready;
    /** The local model's state: loading, ready, failed, stopped; null for a server or before {@code reviewer.ready}. */
    String helperState;
    JsonNode helperStarted;
    String helperError;
    int allowed;
    int asked;
    int refused;
    int failed;
    int timedOut;
    int checks;
    int skipped;
    String lastError;
    final List<Long> durations = new ArrayList<>();
    long slowestMs = -1;
    long slowestChars = -1;
    long longestWaitMs;

    /** The status from a session's events, in order; counts start again at each {@code reviewer.ready} (a resumed run). */
    static ReviewerStatus of(List<JsonNode> events) {
        ReviewerStatus s = new ReviewerStatus();
        for (JsonNode e : events) {
            s.add(e);
        }
        return s;
    }

    void add(JsonNode e) {
        switch (e.path("type").asText()) {
            case "reviewer.ready" -> {
                ReviewerStatus fresh = new ReviewerStatus();
                fresh.ready = e;
                fresh.helperState = local(e) ? (e.hasNonNull("missing") ? "missing" : "loading") : null;
                copy(fresh);
            }
            case "reviewer.helper.started" -> {
                helperState = "ready";
                helperStarted = e;
                helperError = null;
            }
            case "reviewer.helper.failed" -> {
                helperState = "failed";
                helperError = e.path("error").asText();
            }
            case "reviewer.helper.stopped" -> helperState = "stopped";
            case "review.verdict" -> {
                switch (e.path("outcome").asText()) {
                    case "keep" -> allowed++;
                    case "deny" -> refused++;
                    default -> asked++;
                }
                timing(e);
            }
            case "review.failed" -> {
                failed++;
                lastError = e.path("api").asText() + ": " + e.path("error").asText();
                if (timeout(e.path("error").asText())) {
                    timedOut++;
                }
                timing(e);
            }
            case "review.check" -> checks++;
            case "review.skipped" -> skipped++;
            default -> { }
        }
    }

    private void copy(ReviewerStatus f) {
        ready = f.ready;
        helperState = f.helperState;
        helperStarted = null;
        helperError = null;
        allowed = asked = refused = failed = timedOut = checks = skipped = 0;
        lastError = null;
        durations.clear();
        slowestMs = slowestChars = -1;
        longestWaitMs = 0;
    }

    private void timing(JsonNode e) {
        if (!e.has("durationMs")) {
            return;
        }
        long d = e.path("durationMs").asLong();
        durations.add(d);
        if (d > slowestMs) {
            slowestMs = d;
            slowestChars = e.path("inputChars").asLong(-1);
        }
        longestWaitMs = Math.max(longestWaitMs, e.path("waitedMs").asLong(0));
    }

    /** A failure that ran out of time: no answer in {@code timeoutMs}, or a model still loading. */
    static boolean timeout(String error) {
        return error.contains("no answer within") || error.contains("still loading after");
    }

    static boolean local(JsonNode ready) {
        return ready.path("model").asText().equals("local");
    }

    int reviews() {
        return allowed + asked + refused + failed;
    }

    long medianMs() {
        List<Long> d = new ArrayList<>(durations);
        d.sort(null);
        int n = d.size();
        return n == 0 ? -1 : n % 2 == 1 ? d.get(n / 2) : (d.get(n / 2 - 1) + d.get(n / 2)) / 2;
    }

    /** What {@code /reviewer} prints. */
    List<String> lines() {
        List<String> out = new ArrayList<>();
        if (ready == null) {
            out.add("The action reviewer is off.");
            return out;
        }
        out.add("Action reviewer: " + which());
        out.add("  " + thresholds(ready) + (ready.path("checks").asBoolean(true) ? " · rule checks on" : " · rule checks off")
                + " · timeoutMs " + ready.path("timeoutMs").asLong() + " · onError " + ready.path("onError").asText("ask"));
        if (reviews() == 0) {
            out.add("Reviews: none yet" + extras());
        } else {
            out.add(String.format(Locale.ROOT, "Reviews: %d (%d allowed, %d asked, %d refused) · %d failed%s", reviews(), allowed, asked, refused,
                    failed, extras()));
        }
        if (!durations.isEmpty()) {
            out.add("  Time: median " + seconds(medianMs()) + ", slowest " + seconds(slowestMs) + chars(slowestChars)
                    + (longestWaitMs > 0 ? " · waited up to " + seconds(longestWaitMs) + " for the model to load or an earlier review" : ""));
        }
        if (lastError != null) {
            out.add("  Last failure: " + lastError);
        }
        String hint = hint();
        if (hint != null) {
            out.add(hint);
        }
        out.add("Details: jharness log last --type review. --type reviewer.");
        return out;
    }

    private String extras() {
        return (checks > 0 ? " · " + checks + (checks == 1 ? " rule check" : " rule checks") : "")
                + (skipped > 0 ? " · " + skipped + " skipped" : "");
    }

    private String which() {
        if (!local(ready)) {
            return ready.path("model").asText() + " at " + ready.path("url").asText();
        }
        String state = switch (helperState) {
            case "missing" -> ready.path("missing").asText().startsWith("Laya is not downloaded") ? "not downloaded (run jharness models pull laya)"
                    : "can't run: " + ready.path("missing").asText();
            case "ready" -> "ready" + loaded();
            case "failed" -> "failed: " + helperError;
            case "stopped" -> "stopped";
            default -> "loading";
        };
        return "Laya on this machine, " + state;
    }

    private String loaded() {
        long ms = helperStarted.path("loadMs").asLong(-1);
        long mb = helperStarted.path("rssMb").asLong(-1);
        if (ms < 0 && mb < 0) {
            return "";
        }
        return " (" + (ms >= 0 ? "loaded in " + seconds(ms) : "") + (ms >= 0 && mb >= 0 ? ", " : "")
                + (mb >= 0 ? String.format(Locale.ROOT, "%,d MB", mb) : "") + ")";
    }

    /** A plain line when failures are more than a few or timeouts are most of them; null otherwise. */
    String hint() {
        int n = reviews();
        if (timedOut > 0 && (timedOut >= MANY_FAILURES || 2 * timedOut >= n)) {
            String t = seconds(ready.path("timeoutMs").asLong());
            String wait = longestWaitMs > 0 ? "; one waited " + seconds(longestWaitMs) + " before the model saw it" : "";
            return String.format(Locale.ROOT, "%d of %d reviews timed out (%s); the slowest took %s%s%s; consider a larger reviewer.timeoutMs.",
                    timedOut, n, t, seconds(slowestMs), slowestChars >= 0 ? String.format(Locale.ROOT, " with %,d characters", slowestChars) : "",
                    wait);
        }
        if (failed >= MANY_FAILURES) {
            return String.format(Locale.ROOT, "%d of %d reviews failed, so each %s; see the last failure above.", failed, n,
                    ready.path("onError").asText("ask").equals("deny") ? "was refused" : "asked you");
        }
        return null;
    }

    /** "asks below 0.60 (0.15 for build, write), denies below 0.02", as the start-up line says it. */
    static String thresholds(JsonNode ready) {
        Map<Double, List<String>> byValue = new TreeMap<>();
        ready.path("askBelowByKind").properties().forEach(k -> byValue.computeIfAbsent(k.getValue().asDouble(), x -> new ArrayList<>()).add(k.getKey()));
        StringBuilder b = new StringBuilder(String.format(Locale.ROOT, "asks below %.2f", ready.path("askBelow").asDouble()));
        if (!byValue.isEmpty()) {
            List<String> parts = new ArrayList<>();
            byValue.forEach((v, kinds) -> parts.add(String.format(Locale.ROOT, "%.2f for %s", v, String.join(", ", kinds.stream().sorted().toList()))));
            b.append(" (").append(String.join("; ", parts)).append(')');
        }
        return b.append(String.format(Locale.ROOT, ", denies below %.2f", ready.path("denyBelow").asDouble())).toString();
    }

    static String seconds(long ms) {
        if (ms < 1000) {
            return ms + " ms";
        }
        String s = String.format(Locale.ROOT, "%.1f s", ms / 1000.0);
        return s.endsWith(".0 s") ? s.substring(0, s.length() - 4) + " s" : s;
    }

    private static String chars(long n) {
        return n < 0 ? "" : String.format(Locale.ROOT, " (%,d characters)", n);
    }
}
