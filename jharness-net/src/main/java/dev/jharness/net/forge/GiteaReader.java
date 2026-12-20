package dev.jharness.net.forge;

import com.fasterxml.jackson.databind.JsonNode;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Spec 200: reading pull requests on Gitea and Forgejo, whose APIs are the same here. Checks are the head commit's
 * combined status (Actions report there too); the review is each reviewer's latest review, dismissed ones left out.
 */
final class GiteaReader implements PullReader {

    static final GiteaReader INSTANCE = new GiteaReader();
    /** Gitea's default page cap ({@code MAX_RESPONSE_ITEMS}). */
    static final int PAGE = 50;

    private GiteaReader() {}

    @Override
    public Map<String, String> headers(String token) {
        Map<String, String> h = new LinkedHashMap<>();
        h.put("Accept", "application/json");
        if (token != null) {
            h.put("Authorization", "token " + token);
        }
        return h;
    }

    private static String repo(ForgeRepo r) {
        return "/repos/" + r.path().get(0) + "/" + r.path().get(1);
    }

    @Override
    public String list(ForgeRepo repo, int max) {
        return repo(repo) + "/pulls?state=open&sort=newest&limit=" + max;
    }

    private static String state(JsonNode pr) {
        return pr.path("merged").asBoolean(false)
                ? "merged"
                : pr.path("state").asText("").equals("open") ? "open" : "closed";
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
            calls.add(new Call("statuses", repo(repo) + "/commits/" + v.sha + "/status?limit=" + PAGE));
        } else {
            v.noHead();
        }
        calls.add(new Call("reviews", repo(repo) + "/pulls/" + v.number + "/reviews?limit=" + PAGE));
        return calls;
    }

    @Override
    public void read(String call, JsonNode answer, PullView v) {
        switch (call) {
            case "statuses" -> {
                int n = 0;
                for (JsonNode s : answer.path("statuses")) {
                    String st = switch (s.path("status").asText("")) {
                        case "success", "warning" -> "passed";
                        case "skipped" -> "skipped";
                        case "pending" -> "pending";
                        default -> "failed";
                    };
                    v.check(PullView.text(s.get("context")), st, PullView.text(s.get("target_url")));
                    n++;
                }
                if (answer.path("total_count").asInt(0) > n) {
                    v.checksTruncated = true;
                }
            }
            case "reviews" -> {
                for (JsonNode r : answer) {
                    if (r.path("dismissed").asBoolean(false)) {
                        continue;
                    }
                    String who = PullView.text(r.path("user").get("login"));
                    switch (r.path("state").asText("")) {
                        case "APPROVED" -> v.reviewer(who, "approved");
                        case "REQUEST_CHANGES" -> v.reviewer(who, "changes_requested");
                        case "COMMENT" -> {
                            if (!v.reviewers.containsKey(who)
                                    || v.reviewers.get(who).equals("pending")) {
                                v.reviewer(who, "commented");
                            }
                        }
                        case "REQUEST_REVIEW" -> v.requested(who);
                        default -> {}
                    }
                }
            }
            default -> throw new IllegalArgumentException(call);
        }
    }
}
