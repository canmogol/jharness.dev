package dev.jharness.net.forge;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.events.Json;
import java.net.URI;
import java.net.http.HttpRequest;
import java.time.Duration;
import java.util.List;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * Spec 114, 172: GitHub and GitHub Enterprise Server. {@code POST /repos/OWNER/REPO/pulls} on {@code api.github.com} for
 * {@code github.com}, and on {@code https://HOST/api/v3} for a host the user names {@code github} in {@code git.hosts}.
 * The token goes as a bearer token.
 */
public final class GitHubForge implements Forge {

    public static final GitHubForge INSTANCE = new GitHubForge();
    public static final String HOST = "github.com";
    /** github.com's API. */
    public static final URI API = URI.create("https://api.github.com");

    public static final String API_VERSION = "2022-11-28";
    /** A GitHub owner or repository name. */
    private static final Pattern NAME = Pattern.compile("[A-Za-z0-9_.-]{1,100}");

    private GitHubForge() {}

    @Override
    public String kind() {
        return "github";
    }

    @Override
    public String product() {
        return "GitHub";
    }

    @Override
    public Set<String> builtInHosts() {
        return Set.of(HOST);
    }

    @Override
    public ForgeRepo repository(GitRemote remote) {
        List<String> p = remote.path();
        if (p.size() != 2
                || !NAME.matcher(p.get(0)).matches()
                || !NAME.matcher(p.get(1)).matches()) {
            throw new IllegalArgumentException(
                    "pull requests need a https://" + remote.webHost() + "/OWNER/REPO remote");
        }
        return new ForgeRepo(remote.webHost(), p);
    }

    @Override
    public URI api(ForgeRepo repo) {
        return repo.host().equals(HOST) ? API : URI.create("https://" + repo.host() + "/api/v3");
    }

    @Override
    public boolean drafts() {
        return true;
    }

    @Override
    public String permissions() {
        return "Pull requests: read and write";
    }

    @Override
    public String tokenNeeds() {
        return "A fine-grained GitHub token needs Pull requests: read and write, and Contents: read and write (for the push before it) on the"
                + " repository.";
    }

    @Override
    public HttpRequest request(URI api, ForgeRepo repo, Proposal p, String token, Duration timeout) {
        ObjectNode body = Json.object()
                .put("title", p.title())
                .put("head", p.head())
                .put("base", p.base())
                .put("draft", p.draft());
        if (p.body() != null) {
            body.put("body", p.body());
        }
        return HttpRequest.newBuilder(ForgeClient.under(
                        api, "/repos/" + repo.path().get(0) + "/" + repo.path().get(1) + "/pulls"))
                .timeout(timeout)
                .header("Accept", "application/vnd.github+json")
                .header("X-GitHub-Api-Version", API_VERSION)
                .header("Authorization", "Bearer " + token)
                .header("Content-Type", "application/json")
                .POST(ForgeClient.json(body))
                .build();
    }

    @Override
    public Opened opened(int status, JsonNode answer, ForgeRepo repo, Proposal p) {
        if (status != 201) {
            return null;
        }
        return new Opened(
                answer.path("number").asInt(0),
                answer.path("html_url").asText(""),
                answer.path("draft").asBoolean(p.draft()));
    }

    /** GitHub's reason in words: its message and each error's message, with a hint for the usual cases. */
    @Override
    public String refused(int status, JsonNode answer, String raw, ForgeRepo repo, Proposal p, String source) {
        StringBuilder why = new StringBuilder();
        String message = answer.path("message").asText("");
        why.append(message.isBlank() ? ForgeClient.cut(raw) : message);
        for (JsonNode e : answer.path("errors")) {
            String m = e.path("message")
                    .asText((e.path("field").asText("") + " " + e.path("code").asText("")).strip());
            if (!m.isBlank()) {
                why.append("; ").append(m);
            }
        }
        String text = why.toString();
        String r = repo.fullName();
        String hint = switch (status) {
            case 401 ->
                " (" + source
                        + " was refused: it may have expired or been revoked. The user (not the agent) puts a new token in"
                        + " ~/.jharness/secrets (mode 0600) or the environment, then restarts JHarness, which reads secrets only at start)";
            case 403 ->
                " (" + source + " can't open pull requests on " + r + ": a fine-grained token needs"
                        + " Pull requests: read and write and Contents: read on " + r
                        + ", a classic token the repo scope."
                        + " The user (not the agent) changes the token's access on GitHub, or maps another token to "
                        + repo.host() + "/" + r
                        + " in git.credentials in ~/.jharness/settings.json and restarts JHarness)";
            case 404 -> " (no repository " + r + " the token can see)";
            case 422 ->
                text.contains("already exists")
                        ? " (a pull request from " + p.head() + " to " + p.base() + " is already open)"
                        : text.contains("No commits between")
                                ? " (" + p.head() + " has no commits that " + p.base() + " lacks)"
                                : text.contains("head") || text.contains("Head")
                                        ? " (push " + p.head() + " first: api.git({op: \"push\", ref: \"" + p.head()
                                                + "\", setUpstream: true}))"
                                        : "";
            default -> "";
        };
        return "GitHub refused the pull request (HTTP " + status + "): " + text + hint;
    }

    @Override
    public PullReader reader() {
        return GitHubReader.INSTANCE;
    }
}
