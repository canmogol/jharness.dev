package dev.jharness.net.forge;

import com.fasterxml.jackson.databind.JsonNode;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Spec 200: reading merge requests on GitLab. Checks are the jobs of the merge request's head pipeline; the review is
 * each reviewer's state from the reviewers call (GitLab's approval rules aren't read).
 */
final class GitLabReader implements PullReader {

    static final GitLabReader INSTANCE = new GitLabReader();
    /** {@code detailed_merge_status} values while GitLab hasn't decided yet. */
    private static final Set<String> UNDECIDED = Set.of("checking", "unchecked", "preparing", "approvals_syncing");

    private GitLabReader() {}

    @Override
    public Map<String, String> headers(String token) {
        Map<String, String> h = new LinkedHashMap<>();
        h.put("Accept", "application/json");
        if (token != null) {
            h.put("PRIVATE-TOKEN", token);
        }
        return h;
    }

    private static String project(ForgeRepo r) {
        return "/projects/" + id(r);
    }

    private static String id(ForgeRepo r) {
        return URLEncoder.encode(r.fullName(), StandardCharsets.UTF_8);
    }

    @Override
    public String encoded(ForgeRepo repo) {
        return id(repo);
    }

    @Override
    public String list(ForgeRepo repo, int max) {
        return project(repo) + "/merge_requests?state=opened&order_by=created_at&sort=desc&per_page=" + max;
    }

    private static String state(JsonNode mr) {
        return switch (mr.path("state").asText("")) {
            case "opened" -> "open";
            case "merged" -> "merged";
            default -> "closed";
        };
    }

    private static boolean draft(JsonNode mr) {
        return mr.has("draft")
                ? mr.path("draft").asBoolean(false)
                : mr.path("work_in_progress").asBoolean(false);
    }

    @Override
    public List<PullView.Listed> listed(JsonNode answer) {
        List<PullView.Listed> out = new ArrayList<>();
        for (JsonNode mr : answer) {
            out.add(new PullView.Listed(
                    mr.path("iid").asInt(0),
                    PullView.text(mr.get("title")),
                    PullView.text(mr.get("web_url")),
                    state(mr),
                    draft(mr),
                    PullView.text(mr.get("source_branch")),
                    PullView.text(mr.get("target_branch")),
                    PullView.text(mr.path("author").get("username")),
                    PullView.text(mr.get("updated_at"))));
        }
        return out;
    }

    @Override
    public String view(ForgeRepo repo, int number) {
        return project(repo) + "/merge_requests/" + number;
    }

    @Override
    public void viewed(JsonNode mr, PullView v) {
        v.pull(
                mr.path("iid").asInt(0),
                PullView.text(mr.get("title")),
                PullView.text(mr.get("web_url")),
                state(mr),
                draft(mr),
                PullView.text(mr.get("source_branch")),
                PullView.text(mr.get("target_branch")),
                PullView.text(mr.path("author").get("username")),
                PullView.text(mr.get("updated_at")));
        v.sha(PullView.text(mr.get("sha")));
        v.body = PullView.text(mr.get("description"));
        v.mergeable = UNDECIDED.contains(mr.path("detailed_merge_status").asText(""))
                        || !mr.path("has_conflicts").isBoolean()
                ? null
                : !mr.get("has_conflicts").asBoolean();
        v.pipeline = PullReader.id(mr.path("head_pipeline").get("id"));
        String status = PullView.text(mr.path("head_pipeline").get("status"));
        if (status.isEmpty()) {
            // Review F8: no head pipeline (none ran, or the token can't see it) says nothing of the checks.
            v.checksUnknown = true;
            v.notes.add("GitLab names no head pipeline for this merge request");
        } else {
            v.pipelineStatus = status;
        }
        for (JsonNode u : mr.path("reviewers")) {
            v.requested(PullView.text(u.get("username")));
        }
    }

    @Override
    public List<Call> more(ForgeRepo repo, PullView v) {
        List<Call> calls = new ArrayList<>();
        if (v.pipeline > 0) {
            calls.add(new Call("jobs", project(repo) + "/pipelines/" + v.pipeline + "/jobs?per_page=100"));
        }
        calls.add(new Call("reviewers", project(repo) + "/merge_requests/" + v.number + "/reviewers"));
        return calls;
    }

    static String job(JsonNode j) {
        return switch (j.path("status").asText("")) {
            case "success" -> "passed";
            case "failed" -> j.path("allow_failure").asBoolean(false) ? "skipped" : "failed";
            case "canceled" -> "failed";
            case "skipped", "manual" -> "skipped";
            default -> "pending";
        };
    }

    @Override
    public void read(String call, JsonNode answer, PullView v) {
        switch (call) {
            case "jobs" -> {
                for (JsonNode j : answer) {
                    v.check(PullView.text(j.get("name")), job(j), PullView.text(j.get("web_url")));
                }
                if (answer.size() >= 100) {
                    v.checksTruncated = true;
                }
            }
            case "reviewers" -> {
                for (JsonNode r : answer) {
                    v.reviewer(
                            PullView.text(r.path("user").get("username")),
                            switch (r.path("state").asText("")) {
                                case "approved" -> "approved";
                                case "requested_changes" -> "changes_requested";
                                case "reviewed" -> "commented";
                                default -> "pending";
                            });
                }
            }
            default -> throw new IllegalArgumentException(call);
        }
    }
}
