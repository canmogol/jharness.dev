package dev.jharness.net.forge;

import com.fasterxml.jackson.databind.JsonNode;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Spec 200: reading pull requests on GitHub and GitHub Enterprise Server. Checks are the head commit's check runs and
 * its commit statuses; the review is each reviewer's latest review, and requested reviewers without one are pending.
 */
final class GitHubReader implements PullReader {

    static final GitHubReader INSTANCE = new GitHubReader();

    private GitHubReader() {}

    @Override
    public Map<String, String> headers(String token) {
        Map<String, String> h = new LinkedHashMap<>();
        h.put("Accept", "application/vnd.github+json");
        h.put("X-GitHub-Api-Version", GitHubForge.API_VERSION);
        if (token != null) {
            h.put("Authorization", "Bearer " + token);
        }
        return h;
    }

    private static String repo(ForgeRepo r) {
        return "/repos/" + r.path().get(0) + "/" + r.path().get(1);
    }

    @Override
    public String list(ForgeRepo repo, int max) {
        return repo(repo) + "/pulls?state=open&sort=created&direction=desc&per_page=" + max;
    }

    /** List items have no {@code merged}, only {@code merged_at}; an open pull request is open whatever they say. */
    private static String state(JsonNode pr) {
        return pr.path("state").asText("").equals("open")
                ? "open"
                : pr.path("merged").asBoolean(false) || pr.path("merged_at").isTextual() ? "merged" : "closed";
    }

    @Override
    public List<PullView.Listed> listed(JsonNode answer) {
        List<PullView.Listed> out = new ArrayList<>();
        for (JsonNode pr : answer) {
            out.add(new PullView.Listed(
                    pr.path("number").asInt(0),
                    PullView.text(pr.get("title")),
                    PullView.text(pr.get("html_url")),
                    state(pr),
                    pr.path("draft").asBoolean(false),
                    PullView.text(pr.path("head").get("ref")),
                    PullView.text(pr.path("base").get("ref")),
                    PullView.text(pr.path("user").get("login")),
                    PullView.text(pr.get("updated_at"))));
        }
        return out;
    }

    @Override
    public String view(ForgeRepo repo, int number) {
        return repo(repo) + "/pulls/" + number;
    }

    @Override
    public void viewed(JsonNode pr, PullView v) {
        v.pull(
                pr.path("number").asInt(0),
                PullView.text(pr.get("title")),
                PullView.text(pr.get("html_url")),
                state(pr),
                pr.path("draft").asBoolean(false),
                PullView.text(pr.path("head").get("ref")),
                PullView.text(pr.path("base").get("ref")),
                PullView.text(pr.path("user").get("login")),
                PullView.text(pr.get("updated_at")));
        v.sha(PullView.text(pr.path("head").get("sha")));
        v.body = PullView.text(pr.get("body"));
        v.mergeable = pr.path("mergeable").isBoolean() ? pr.get("mergeable").asBoolean() : null;
        for (JsonNode u : pr.path("requested_reviewers")) {
            v.requested(PullView.text(u.get("login")));
        }
    }

    @Override
    public List<Call> more(ForgeRepo repo, PullView v) {
        List<Call> calls = new ArrayList<>();
        if (v.sha != null) {
            calls.add(new Call("checks", repo(repo) + "/commits/" + v.sha + "/check-runs?per_page=100"));
            calls.add(new Call("statuses", repo(repo) + "/commits/" + v.sha + "/status?per_page=100"));
        } else {
            v.noHead();
        }
        calls.add(new Call("reviews", repo(repo) + "/pulls/" + v.number + "/reviews?per_page=100"));
        return calls;
    }

    /** The last page's number in a Link header ({@code <URL?…&page=N>; rel="last"}), or -1; read without a regular expression. */
    static int lastPage(String link) {
        if (link == null || link.length() > 4_096) {
            return -1;
        }
        for (String part : link.split(",")) {
            int open = part.indexOf('<');
            int close = part.indexOf('>', open + 1);
            if (open < 0
                    || close < 0
                    || !part.substring(close + 1).replace(" ", "").contains(";rel=\"last\"")) {
                continue;
            }
            String url = part.substring(open + 1, close);
            int q = url.indexOf('?');
            for (String kv : q < 0 ? new String[0] : url.substring(q + 1).split("&")) {
                if (kv.startsWith("page=")
                        && kv.length() > 5
                        && kv.length() <= 11
                        && kv.substring(5).chars().allMatch(Character::isDigit)) {
                    return Integer.parseInt(kv.substring(5));
                }
            }
        }
        return -1;
    }

    /** Review F8: reviews come oldest first; with a full first page, the last page holds the newest. Pages between are skipped. */
    @Override
    public Call next(Call done, JsonNode answer, String link, ForgeRepo repo, PullView v) {
        if (!done.name().equals("reviews") || done.path().contains("&page=") || answer.size() < 100) {
            return null;
        }
        int last = lastPage(link);
        if (last < 2) {
            v.reviewTruncated = last < 0; // a full page and no last page named: there may be more
            return null;
        }
        v.reviewTruncated = last > 2;
        return new Call("reviews", done.path() + "&page=" + last);
    }

    /** A check run's state from its status and conclusion. */
    static String run(JsonNode r) {
        if (!r.path("status").asText("").equals("completed")) {
            return "pending";
        }
        return switch (r.path("conclusion").asText("")) {
            case "success", "neutral" -> "passed";
            case "skipped", "stale" -> "skipped";
            default -> "failed";
        };
    }

    @Override
    public void read(String call, JsonNode answer, PullView v) {
        switch (call) {
            case "checks" -> {
                int n = 0;
                for (JsonNode r : answer.path("check_runs")) {
                    v.check(PullView.text(r.get("name")), run(r), PullView.text(r.get("html_url")));
                    n++;
                }
                if (answer.path("total_count").asInt(0) > n) {
                    v.checksTruncated = true;
                }
            }
            case "statuses" -> {
                if (answer.path("total_count").asInt(0)
                        > answer.path("statuses").size()) {
                    v.checksTruncated = true;
                }
                for (JsonNode s : answer.path("statuses")) {
                    String st = switch (s.path("state").asText("")) {
                        case "success" -> "passed";
                        case "pending" -> "pending";
                        default -> "failed";
                    };
                    v.check(PullView.text(s.get("context")), st, PullView.text(s.get("target_url")));
                }
            }
            case "reviews" -> {
                for (JsonNode r : answer) {
                    String who = PullView.text(r.path("user").get("login"));
                    switch (r.path("state").asText("")) {
                        case "APPROVED" -> v.reviewer(who, "approved");
                        case "CHANGES_REQUESTED" -> v.reviewer(who, "changes_requested");
                        case "DISMISSED" -> v.reviewer(who, "commented");
                        case "COMMENTED" -> {
                            if (!v.reviewers.containsKey(who)
                                    || v.reviewers.get(who).equals("pending")) {
                                v.reviewer(who, "commented");
                            }
                        }
                        default -> {}
                    }
                }
            }
            default -> throw new IllegalArgumentException(call);
        }
    }
}
