package dev.jharness.cli;

import com.fasterxml.jackson.databind.JsonNode;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.TreeMap;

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
    int failedRefused;
    int timedOut;
    /** Spec 153: the helper's last calibration, the last stop (kept after a restart) and the restarts after timeouts. */
    JsonNode calibrated;

    String lastStop;
    int timeoutRestarts;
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
                lastStop = helperError;
            }
            case "reviewer.helper.restarted" -> {
                timeoutRestarts++;
                helperState = "loading";
            }
            case "reviewer.helper.calibrated" -> calibrated = e;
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
                if (e.path("outcome").asText().equals("deny")) {
                    failedRefused++;
                }
                lastError = e.path("api").asText() + ": " + e.path("error").asText();
                if (timeout(e.path("error").asText())) {
                    // Spec 153 (F-06): its time is the timeout, not the model's; it counts apart.
                    timedOut++;
                    longestWaitMs = Math.max(longestWaitMs, e.path("waitedMs").asLong(0));
                } else {
                    timing(e);
                }
            }
            case "review.check" -> checks++;
            case "review.skipped" -> skipped++;
            default -> {}
        }
    }

    private void copy(ReviewerStatus f) {
        ready = f.ready;
        helperState = f.helperState;
        helperStarted = null;
        helperError = null;
        allowed = asked = refused = failed = failedRefused = timedOut = checks = skipped = timeoutRestarts = 0;
        calibrated = null;
        lastStop = null;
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
        out.add("  " + thresholds(ready)
                + (ready.path("checks").asBoolean(true) ? " · rule checks on" : " · rule checks off"));
        out.add("  timeoutMs " + ready.path("timeoutMs").asLong() + " · onError "
                + ready.path("onError").asText("ask"));
        if (local(ready) && !"missing".equals(helperState)) {
            out.add("  Input: " + input());
        }
        if (lastStop != null && "ready".equals(helperState)) {
            out.add("  Last stop: " + lastStop + "; it started again");
        }
        if (timeoutRestarts > 0) {
            out.add("  Restarted " + timeoutRestarts + (timeoutRestarts == 1 ? " time" : " times")
                    + " after a review timed out");
        }
        if (reviews() == 0) {
            out.add("Reviews: none yet" + extras());
        } else {
            out.add(String.format(
                    Locale.ROOT,
                    "Reviews: %d (%d allowed, %d asked, %d refused) · %d failed%s%s",
                    reviews(),
                    allowed,
                    asked,
                    refused,
                    failed,
                    failedOutcome(),
                    extras()));
        }
        if (!durations.isEmpty() || timedOut > 0) {
            List<String> parts = new ArrayList<>();
            if (!durations.isEmpty()) {
                parts.add("median " + seconds(medianMs()) + ", slowest " + seconds(slowestMs) + chars(slowestChars));
            }
            if (timedOut > 0) {
                parts.add(timedOut + " timed out at "
                        + seconds(ready.path("timeoutMs").asLong()));
            }
            if (longestWaitMs > 0) {
                parts.add("waited up to " + seconds(longestWaitMs) + " for the model to load or an earlier review");
            }
            out.add("  Time: " + String.join(" · ", parts));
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

    /** Spec 153 (F-06): what the failures did, as {@code onError} said. */
    private String failedOutcome() {
        if (failed == 0) {
            return "";
        }
        int askedYou = failed - failedRefused;
        if (failedRefused == 0) {
            return " and asked you";
        }
        if (askedYou == 0) {
            return failed == 1 ? " and was refused" : " and were refused";
        }
        return " (" + askedYou + " asked you, " + failedRefused + " refused)";
    }

    /** Spec 153, AC-08: how much request text Laya gets per review, from the helper's calibration. */
    private String input() {
        if (calibrated == null) {
            return "200 characters of request per review until the model is calibrated";
        }
        int n = calibrated.path("inputBudgetChars").asInt();
        String target = seconds(calibrated.path("targetMs").asLong(3000));
        String shortOne =
                calibrated.has("shortMs") ? seconds(calibrated.path("shortMs").asLong()) : null;
        if (calibrated.has("error")) {
            return String.format(
                    Locale.ROOT,
                    "%,d characters of request per review, the least: %s",
                    n,
                    calibrated.path("error").asText());
        }
        if (calibrated.path("reached").asBoolean()) {
            return String.format(
                    Locale.ROOT,
                    "up to %,d characters of request per review, for about %s here%s",
                    n,
                    target,
                    shortOne == null ? "" : " (a short review takes " + shortOne + ")");
        }
        return String.format(
                Locale.ROOT,
                "%,d characters of request per review, the least; a review takes longer than %s here even so%s",
                n,
                target,
                shortOne == null ? "" : " (a short one takes " + shortOne + ")");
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
            case "missing" ->
                ready.path("missing").asText().startsWith("Laya is not downloaded")
                        ? "not downloaded (run jharness models pull laya)"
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
            String wait =
                    longestWaitMs > 0 ? "; one waited " + seconds(longestWaitMs) + " before the model saw it" : "";
            String slowest = durations.isEmpty()
                    ? "none finished"
                    : "the slowest that finished took " + seconds(slowestMs)
                            + (slowestChars >= 0
                                    ? String.format(Locale.ROOT, " with %,d characters", slowestChars)
                                    : "");
            return String.format(
                    Locale.ROOT,
                    "%d of %d reviews timed out (%s); %s%s. A larger reviewer.timeoutMs (at most %d) gives each"
                            + " more time; a timeout restarts the model, so it doesn't delay the next review.",
                    timedOut,
                    n,
                    t,
                    slowest,
                    wait,
                    dev.jharness.config.ReviewerSettings.MAX_TIMEOUT_MS);
        }
        if (failed >= MANY_FAILURES) {
            return String.format(
                    Locale.ROOT,
                    "%d of %d reviews failed, so each %s; see the last failure above.",
                    failed,
                    n,
                    ready.path("onError").asText("ask").equals("deny") ? "was refused" : "asked you");
        }
        return null;
    }

    /** "asks below 0.60 (0.15 for build, write), denies below 0.02", as the start-up line says it. */
    static String thresholds(JsonNode ready) {
        Map<Double, List<String>> byValue = new TreeMap<>();
        ready.path("askBelowByKind")
                .properties()
                .forEach(k -> byValue.computeIfAbsent(k.getValue().asDouble(), x -> new ArrayList<>())
                        .add(k.getKey()));
        StringBuilder b = new StringBuilder(String.format(
                Locale.ROOT, "asks below %.2f", ready.path("askBelow").asDouble()));
        if (!byValue.isEmpty()) {
            List<String> parts = new ArrayList<>();
            byValue.forEach((v, kinds) -> parts.add(String.format(
                    Locale.ROOT,
                    "%.2f for %s",
                    v,
                    String.join(", ", kinds.stream().sorted().toList()))));
            b.append(" (").append(String.join("; ", parts)).append(')');
        }
        return b.append(String.format(
                        Locale.ROOT,
                        ", denies below %.2f",
                        ready.path("denyBelow").asDouble()))
                .toString();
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
