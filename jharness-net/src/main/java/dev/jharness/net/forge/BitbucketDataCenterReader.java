package dev.jharness.net.forge;

import com.fasterxml.jackson.databind.JsonNode;
import java.net.URI;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Spec 200: reading pull requests on Bitbucket Data Center. The read base is {@code https://HOST/rest}, on the git host
 * as the API is, because build statuses are under {@code /rest/build-status/latest} beside {@code /rest/api/latest}.
 * Checks are the head commit's build statuses; the review is the reviewers' statuses; {@code mergeable} is from the
 * {@code /merge} call's {@code conflicted}.
 */
final class BitbucketDataCenterReader implements PullReader {

    static final BitbucketDataCenterReader INSTANCE = new BitbucketDataCenterReader();

    private BitbucketDataCenterReader() {}

    @Override
    public URI base(Forge f, ForgeRepo repo) {
        return URI.create("https://" + repo.host() + "/rest");
    }

    @Override
    public Map<String, String> headers(String token) {
        Map<String, String> h = new LinkedHashMap<>();
        h.put("Accept", "application/json");
        if (token != null) {
            h.put("Authorization", "Bearer " + token);
        }
        return h;
    }

    private static String repo(ForgeRepo r) {
        return "/api/latest/projects/" + r.path().get(0) + "/repos/" + r.path().get(1) + "/pull-requests";
    }

    @Override
    public String list(ForgeRepo repo, int max) {
        return repo(repo) + "?state=OPEN&order=NEWEST&limit=" + max;
    }

    private static String state(JsonNode pr) {
        return switch (pr.path("state").asText("")) {
            case "OPEN" -> "open";
            case "MERGED" -> "merged";
            default -> "closed";
        };
    }

    private static String when(JsonNode ms) {
        return ms != null && ms.canConvertToLong()
                ? Instant.ofEpochMilli(ms.asLong()).toString()
                : "";
    }

    private static String user(JsonNode u) {
        String name = PullView.text(u.get("name"));
        return name.isEmpty() ? PullView.text(u.get("displayName")) : name;
    }

    private static PullView.Listed one(JsonNode pr) {
        return new PullView.Listed(
                pr.path("id").asInt(0),
                PullView.text(pr.get("title")),
                PullView.text(pr.path("links").path("self").path(0).get("href")),
                state(pr),
                pr.path("draft").asBoolean(false),
                PullView.text(pr.path("fromRef").get("displayId")),
                PullView.text(pr.path("toRef").get("displayId")),
                user(pr.path("author").path("user")),
                when(pr.get("updatedDate")));
    }

    @Override
    public List<PullView.Listed> listed(JsonNode answer) {
        List<PullView.Listed> out = new ArrayList<>();
        answer.path("values").forEach(pr -> out.add(one(pr)));
        return out;
    }

    @Override
    public String view(ForgeRepo repo, int number) {
        return repo(repo) + "/" + number;
    }

    @Override
    public void viewed(JsonNode pr, PullView v) {
        PullView.Listed l = one(pr);
        v.pull(l.number(), l.title(), l.url(), l.state(), l.draft(), l.head(), l.base(), l.author(), l.updatedAt());
        v.sha(PullView.text(pr.path("fromRef").get("latestCommit")));
        v.body = PullView.text(pr.get("description"));
        for (JsonNode r : pr.path("reviewers")) {
            v.reviewer(
                    user(r.path("user")),
                    switch (r.path("status").asText("")) {
                        case "APPROVED" -> "approved";
                        case "NEEDS_WORK" -> "changes_requested";
                        default -> "pending";
                    });
        }
    }

    @Override
    public List<Call> more(ForgeRepo repo, PullView v) {
        List<Call> calls = new ArrayList<>();
        if (v.state.equals("open")) {
            calls.add(new Call("merge", repo(repo) + "/" + v.number + "/merge"));
        }
        if (v.sha != null) {
            calls.add(new Call("builds", "/build-status/latest/commits/" + v.sha + "?limit=100"));
        } else {
            v.noHead();
        }
        return calls;
    }

    @Override
    public void read(String call, JsonNode answer, PullView v) {
        switch (call) {
            case "merge" ->
                v.mergeable = answer.path("outcome").asText("").equals("UNKNOWN")
                                || !answer.path("conflicted").isBoolean()
                        ? null
                        : !answer.get("conflicted").asBoolean();
            case "builds" -> {
                for (JsonNode b : answer.path("values")) {
                    String st = switch (b.path("state").asText("")) {
                        case "SUCCESSFUL" -> "passed";
                        case "FAILED", "CANCELLED" -> "failed";
                        default -> "pending";
                    };
                    String name = PullView.text(b.get("name"));
                    v.check(name.isEmpty() ? PullView.text(b.get("key")) : name, st, PullView.text(b.get("url")));
                }
                if (answer.has("isLastPage") && !answer.path("isLastPage").asBoolean(true)) {
                    v.checksTruncated = true;
                }
            }
            default -> throw new IllegalArgumentException(call);
        }
    }
}
