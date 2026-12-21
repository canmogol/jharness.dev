package dev.jharness.net.forge;

import com.fasterxml.jackson.databind.JsonNode;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Spec 200: reading pull requests on Bitbucket Cloud, under {@code api.bitbucket.org/2.0}. Checks are the pull request's
 * commit statuses; the review is the participants' states. Cloud says nothing of conflicts, so {@code mergeable} is null.
 */
final class BitbucketCloudReader implements PullReader {

    static final BitbucketCloudReader INSTANCE = new BitbucketCloudReader();

    private BitbucketCloudReader() {}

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
        return "/repositories/" + r.path().get(0) + "/" + r.path().get(1) + "/pullrequests";
    }

    @Override
    public String list(ForgeRepo repo, int max) {
        return repo(repo) + "?state=OPEN&sort=-created_on&pagelen=" + max;
    }

    private static String state(JsonNode pr) {
        return switch (pr.path("state").asText("")) {
            case "OPEN" -> "open";
            case "MERGED" -> "merged";
            default -> "closed";
        };
    }

    /** An account's name: its nickname, else its display name. */
    static String name(JsonNode account) {
        String nick = PullView.text(account.get("nickname"));
        return nick.isEmpty() ? PullView.text(account.get("display_name")) : nick;
    }

    private static PullView.Listed one(JsonNode pr) {
        return new PullView.Listed(
                pr.path("id").asInt(0),
                PullView.text(pr.get("title")),
                PullView.text(pr.path("links").path("html").get("href")),
                state(pr),
                pr.path("draft").asBoolean(false),
                PullView.text(pr.path("source").path("branch").get("name")),
                PullView.text(pr.path("destination").path("branch").get("name")),
                name(pr.path("author")),
                PullView.text(pr.get("updated_on")));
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
        v.sha(PullView.text(pr.path("source").path("commit").get("hash")));
        v.body = PullView.text(pr.get("description"));
        for (JsonNode p : pr.path("participants")) {
            String who = name(p.path("user"));
            switch (p.path("state").asText("")) {
                case "approved" -> v.reviewer(who, "approved");
                case "changes_requested" -> v.reviewer(who, "changes_requested");
                default -> {
                    if (p.path("approved").asBoolean(false)) {
                        v.reviewer(who, "approved");
                    } else if (p.path("role").asText("").equals("REVIEWER")) {
                        v.requested(who);
                    }
                }
            }
        }
        for (JsonNode r : pr.path("reviewers")) {
            v.requested(name(r));
        }
    }

    @Override
    public List<Call> more(ForgeRepo repo, PullView v) {
        return List.of(new Call("statuses", repo(repo) + "/" + v.number + "/statuses?pagelen=100"));
    }

    @Override
    public void read(String call, JsonNode answer, PullView v) {
        if (!call.equals("statuses")) {
            throw new IllegalArgumentException(call);
        }
        for (JsonNode s : answer.path("values")) {
            String st = switch (s.path("state").asText("")) {
                case "SUCCESSFUL" -> "passed";
                case "INPROGRESS" -> "pending";
                default -> "failed";
            };
            String name = PullView.text(s.get("name"));
            v.check(name.isEmpty() ? PullView.text(s.get("key")) : name, st, PullView.text(s.get("url")));
        }
        if (answer.path("next").isTextual()) {
            v.checksTruncated = true;
        }
    }
}
