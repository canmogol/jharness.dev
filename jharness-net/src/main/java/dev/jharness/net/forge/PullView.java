package dev.jharness.net.forge;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.events.Json;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Spec 200: a pull request as {@code api.git({op: "prView"})} returns it, built by a {@link PullReader} from the host's
 * answers. States are mapped to the same words on every host; text is cut to the spec's bounds.
 */
public final class PullView {

    public static final int TITLE_CHARS = 256;
    public static final int BODY_CHARS = 4_000;
    public static final int NAME_CHARS = 200;
    public static final int URL_CHARS = 2_048;
    /** The most check runs and reviewers a result holds. */
    public static final int MAX_ITEMS = 100;

    /** A pull request in a list. */
    public record Listed(
            int number,
            String title,
            String url,
            String state,
            boolean draft,
            String head,
            String base,
            String author,
            String updatedAt) {

        ObjectNode json() {
            return Json.object()
                    .put("number", number)
                    .put("title", cut(title, TITLE_CHARS))
                    .put("url", cut(url, URL_CHARS))
                    .put("state", state)
                    .put("draft", draft)
                    .put("head", cut(head, NAME_CHARS))
                    .put("base", cut(base, NAME_CHARS))
                    .put("author", cut(author, NAME_CHARS))
                    .put("updatedAt", cut(updatedAt, NAME_CHARS));
        }
    }

    /** One check run or commit status. */
    public record Check(String name, String state, String url) {}

    int number;
    String title = "";
    String url = "";
    /** {@code open}, {@code closed} or {@code merged}. */
    String state = "open";

    boolean draft;
    String head = "";
    String base = "";
    String author = "";
    String updatedAt = "";
    /** The head commit, checked by {@link PullReader#sha}; null when the answer had none. */
    String sha;

    String body = "";
    Boolean mergeable;
    /** GitLab: the head pipeline's id, or -1. */
    long pipeline = -1;

    final List<Check> checks = new ArrayList<>();
    /** Runs the host has beyond the ones read, or more than {@link #MAX_ITEMS}. */
    boolean checksTruncated;
    /** Whether a checks call was refused or couldn't be made. */
    boolean checksUnknown;
    /** Reviewer to state, in the order first seen. */
    final Map<String, String> reviewers = new LinkedHashMap<>();

    boolean reviewUnknown;
    /** Review F8: reviews or reviewers the host has beyond the ones read. */
    boolean reviewTruncated;
    /** Review F8: GitLab's head pipeline status, the checks' overall state when set; null elsewhere. */
    String pipelineStatus;

    final List<String> notes = new ArrayList<>();

    public PullView() {}

    // --- Setters the readers use -----------------------------------------------------------------

    void pull(
            int number,
            String title,
            String url,
            String state,
            boolean draft,
            String head,
            String base,
            String author,
            String updatedAt) {
        this.number = number;
        this.title = title;
        this.url = url;
        this.state = state;
        this.draft = draft;
        this.head = head;
        this.base = base;
        this.author = author;
        this.updatedAt = updatedAt;
    }

    void check(String name, String state, String url) {
        if (checks.size() >= MAX_ITEMS) {
            checksTruncated = true;
            return;
        }
        checks.add(new Check(cut(name, NAME_CHARS), state, cut(url, URL_CHARS)));
    }

    /** A reviewer's latest state; {@code null} name is skipped. */
    void reviewer(String name, String state) {
        if (name == null || name.isBlank()) {
            return;
        }
        if (!reviewers.containsKey(name) && reviewers.size() >= MAX_ITEMS) {
            reviewTruncated = true;
            return;
        }
        reviewers.put(cut(name, NAME_CHARS), state);
    }

    /** A reviewer asked for a review, unless they already have a state. */
    void requested(String name) {
        if (name != null && !name.isBlank() && !reviewers.containsKey(name)) {
            reviewer(name, "pending");
        }
    }

    /** The head commit, if it is one; else null. */
    void sha(String s) {
        this.sha = PullReader.sha(s);
    }

    /** The answer named no head commit (or not one that is a SHA), so its checks can't be read. */
    void noHead() {
        checksUnknown = true;
        notes.add("the answer named no head commit, so its checks weren't read");
    }

    /** Whether a follow-up call reads checks, rather than reviews or mergeability. */
    static boolean checksCall(String name) {
        return switch (name) {
            case "checks", "statuses", "jobs", "builds" -> true;
            default -> false;
        };
    }

    /** A follow-up call that failed: its part is unknown and the reason is a note. */
    void failed(String call, String why) {
        if (checksCall(call)) {
            checksUnknown = true;
        } else if (!call.equals("merge")) {
            reviewUnknown = true;
        }
        notes.add(why);
    }

    // --- Shared state words ------------------------------------------------------------------------

    /**
     * The overall state of the checks: {@code failing} if any run failed, else {@code unknown} if a source was refused,
     * else {@code pending}, {@code passing} or {@code none}.
     */
    String checksState() {
        if (pipelineStatus != null) {
            // Review F8: the pipeline's own status counts downstream pipelines and manual jobs the job list doesn't
            // show.
            return switch (pipelineStatus) {
                case "success" -> "passing";
                case "failed", "canceled" -> "failing";
                case "skipped" -> "none";
                default -> "pending";
            };
        }
        if (checks.stream().anyMatch(c -> c.state().equals("failed"))) {
            return "failing";
        }
        // Review F1: with a source refused, only a failure is known; anything else may hide one.
        if (checksUnknown) {
            return "unknown";
        }
        if (checks.stream().anyMatch(c -> c.state().equals("pending"))) {
            return "pending";
        }
        return checks.isEmpty() ? "none" : "passing";
    }

    /**
     * The overall review state: {@code changes_requested} if anyone asked for changes, else {@code unknown} if the reviews
     * call was refused, else {@code approved}, {@code pending} or {@code none}.
     */
    String reviewState() {
        if (reviewers.containsValue("changes_requested")) {
            return "changes_requested";
        }
        // Review F1: a refused reviews call may hide a request for changes.
        if (reviewUnknown) {
            return "unknown";
        }
        if (reviewers.containsValue("approved")) {
            return "approved";
        }
        return reviewers.isEmpty() ? "none" : "pending";
    }

    private int count(String s) {
        return (int) checks.stream().filter(c -> c.state().equals(s)).count();
    }

    private int reviewers(String s) {
        return (int) reviewers.values().stream().filter(s::equals).count();
    }

    /** The result's fields, without git's. */
    public ObjectNode json() {
        ObjectNode o = Json.object()
                .put("number", number)
                .put("title", cut(title, TITLE_CHARS))
                .put("url", cut(url, URL_CHARS))
                .put("state", state)
                .put("draft", draft)
                .put("head", cut(head, NAME_CHARS))
                .put("base", cut(base, NAME_CHARS))
                .put("author", cut(author, NAME_CHARS))
                .put("updatedAt", cut(updatedAt, NAME_CHARS));
        if (sha == null) {
            o.putNull("headSha");
        } else {
            o.put("headSha", sha);
        }
        o.put("body", cut(body, BODY_CHARS));
        if (mergeable == null) {
            o.putNull("mergeable");
        } else {
            o.put("mergeable", mergeable);
        }
        ObjectNode c = o.putObject("checks")
                .put("state", checksState())
                .put("total", checks.size())
                .put("passed", count("passed"))
                .put("failed", count("failed"))
                .put("pending", count("pending"))
                .put("skipped", count("skipped"));
        ArrayNode runs = c.putArray("runs");
        checks.forEach(k ->
                runs.addObject().put("name", k.name()).put("state", k.state()).put("url", k.url()));
        c.put("truncated", checksTruncated);
        ObjectNode r = o.putObject("review")
                .put("state", reviewState())
                .put("approvals", reviewers("approved"))
                .put("changesRequested", reviewers("changes_requested"));
        ArrayNode who = r.putArray("reviewers");
        reviewers.forEach((k, v) -> who.addObject().put("name", k).put("state", v));
        r.put("truncated", reviewTruncated);
        ArrayNode n = o.putArray("notes");
        notes.forEach(n::add);
        return o;
    }

    /** The result's {@code output}: the pull request, its link, its checks and its review, a line each. */
    String output(Forge f) {
        int passed = count("passed"), failed = count("failed"), pending = count("pending");
        int approvals = reviewers("approved");
        int changes = reviewers("changes_requested");
        StringBuilder b = new StringBuilder();
        b.append(f.reference(number))
                .append(' ')
                .append(state)
                .append(draft ? " (draft)" : "")
                .append(": ")
                .append(line(title, TITLE_CHARS))
                .append(" (")
                .append(line(head, NAME_CHARS))
                .append(" → ")
                .append(line(base, NAME_CHARS))
                .append(")\n");
        b.append(line(url, URL_CHARS)).append('\n');
        b.append("checks: ").append(checksState());
        if (!checks.isEmpty()) {
            b.append(" (")
                    .append(passed)
                    .append(" passed, ")
                    .append(failed)
                    .append(" failed, ")
                    .append(pending)
                    .append(" pending)");
        }
        b.append('\n').append("review: ").append(reviewState());
        if (approvals > 0 || changes > 0) {
            b.append(" (").append(approvals).append(approvals == 1 ? " approval" : " approvals");
            if (changes > 0) {
                b.append(", ").append(changes).append(" asked for changes");
            }
            b.append(')');
        }
        b.append('\n');
        notes.forEach(x -> b.append("note: ").append(line(x, BODY_CHARS)).append('\n'));
        return b.toString();
    }

    /** Review F4: {@code s} for an output line: whitespace and control characters made one space, then cut to {@code max}. */
    static String line(String s, int max) {
        return cut(
                s == null
                        ? ""
                        : s.replaceAll("[\\s\\p{Cntrl}\\u0085\\u2028\\u2029]+", " ")
                                .strip(),
                max);
    }

    /** {@code s} cut to {@code max} characters, never null; a cut ends in "…". */
    static String cut(String s, int max) {
        if (s == null) {
            return "";
        }
        return s.length() <= max ? s : s.substring(0, max - 1) + "…";
    }

    /** A text field, or "" when it is missing or not text. */
    static String text(JsonNode n) {
        return n != null && n.isTextual() ? n.asText() : "";
    }
}
