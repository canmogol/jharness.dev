package dev.jharness.net.forge;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.events.Json;
import java.net.URI;
import java.net.http.HttpRequest;
import java.time.Duration;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * Spec 173 (D-228): Bitbucket Cloud, {@code bitbucket.org} only. Its API is on another host, {@code api.bitbucket.org/2.0}:
 * {@code POST /repositories/WORKSPACE/REPO/pullrequests}. The token is the {@code bitbucket.org} key's, sent as a bearer
 * token: Atlassian API tokens take Bearer without the account email, and repository, project and workspace access tokens
 * take only Bearer. git over https gets it as Basic with the user {@code x-token-auth}, which both kinds of token accept.
 * Drafts are the create body's {@code draft} field.
 */
public final class BitbucketCloudForge implements Forge {

    public static final BitbucketCloudForge INSTANCE = new BitbucketCloudForge();
    public static final String HOST = "bitbucket.org";
    /** The API for every {@code bitbucket.org} repository; fixed, never taken from an answer or a project. */
    public static final URI API = URI.create("https://api.bitbucket.org/2.0");
    /** A workspace ID or repository slug. */
    private static final Pattern NAME = Pattern.compile("[A-Za-z0-9_.-]{1,128}");

    private BitbucketCloudForge() {}

    @Override
    public String kind() {
        return "bitbucket";
    }

    @Override
    public String product() {
        return "Bitbucket Cloud";
    }

    @Override
    public Set<String> builtInHosts() {
        return Set.of(HOST);
    }

    @Override
    public ForgeRepo repository(GitRemote remote) {
        List<String> p = remote.path();
        if (!remote.webHost().equals(HOST)
                || p.size() != 2
                || !NAME.matcher(p.get(0)).matches()
                || !NAME.matcher(p.get(1)).matches()) {
            throw new IllegalArgumentException(
                    "Bitbucket Cloud pull requests need a https://bitbucket.org/WORKSPACE/REPO or"
                            + " git@bitbucket.org:WORKSPACE/REPO.git remote");
        }
        return new ForgeRepo(HOST, p);
    }

    @Override
    public URI api(ForgeRepo repo) {
        if (!repo.host().equals(HOST)) {
            // Another host's token must never go to Bitbucket Cloud's API.
            throw new IllegalArgumentException("Bitbucket Cloud is bitbucket.org only, not " + repo.host());
        }
        return API;
    }

    @Override
    public boolean drafts() {
        return true;
    }

    @Override
    public String permissions() {
        return "the write:pullrequest:bitbucket scope (pullrequest:write for an access token)";
    }

    @Override
    public String tokenNeeds() {
        return "A Bitbucket Cloud API token needs the write:pullrequest:bitbucket scope, and write:repository:bitbucket for the push before"
                + " it; a repository, project or workspace access token needs pullrequest:write and repository:write.";
    }

    @Override
    public String gitAuthorization(String token) {
        return "Basic " + Forge.basic("x-token-auth", token);
    }

    @Override
    public HttpRequest request(URI api, ForgeRepo repo, Proposal p, String token, Duration timeout) {
        ObjectNode body = Json.object().put("title", p.title());
        body.putObject("source").putObject("branch").put("name", p.head());
        body.putObject("destination").putObject("branch").put("name", p.base());
        if (p.body() != null) {
            body.put("description", p.body());
        }
        if (p.draft()) {
            body.put("draft", true);
        }
        return HttpRequest.newBuilder(ForgeClient.under(
                        api,
                        "/repositories/" + repo.path().get(0) + "/"
                                + repo.path().get(1) + "/pullrequests"))
                .timeout(timeout)
                .header("Accept", "application/json")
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
                answer.path("id").asInt(0),
                answer.path("links").path("html").path("href").asText(""),
                answer.path("draft").asBoolean(false));
    }

    /** Bitbucket Cloud's error: {@code {"type": "error", "error": {"message", "detail", "fields"}}}. */
    static String words(JsonNode answer, String raw) {
        JsonNode e = answer.path("error");
        StringBuilder b = new StringBuilder(e.path("message").asText(""));
        if (e.path("detail").isTextual() && !e.path("detail").asText().isBlank()) {
            b.append(b.isEmpty() ? "" : ": ").append(e.path("detail").asText());
        }
        if (e.path("fields").isObject()) {
            e.path("fields").properties().forEach(f -> {
                StringBuilder line = new StringBuilder(f.getKey());
                if (f.getValue().isArray()) {
                    f.getValue().forEach(x -> line.append(" ").append(x.asText()));
                } else {
                    line.append(" ").append(f.getValue().asText());
                }
                b.append(b.isEmpty() ? "" : "; ").append(line);
            });
        }
        return b.isEmpty() ? ForgeClient.cut(raw) : ForgeClient.cut(b.toString());
    }

    @Override
    public String refused(int status, JsonNode answer, String raw, ForgeRepo repo, Proposal p, String source) {
        String text = words(answer, raw);
        String lower = text.toLowerCase(Locale.ROOT);
        String r = repo.fullName();
        String hint = switch (status) {
            case 401 ->
                " (" + source
                        + " was refused: it may have expired or been revoked. The user (not the agent) puts a new token in"
                        + " ~/.jharness/secrets (mode 0600) or the environment, then restarts JHarness, which reads secrets only at start)";
            case 403 ->
                " (" + source + " can't open pull requests on " + r
                        + ": an API token needs the write:pullrequest:bitbucket scope, an"
                        + " access token pullrequest:write, and write access to " + r
                        + ". The user (not the agent) makes a new token on Bitbucket,"
                        + " or maps another token to bitbucket.org/"
                        + repo.path().getFirst() + " in git.credentials in ~/.jharness/settings.json"
                        + " and restarts JHarness)";
            case 404 -> " (no repository " + r + " the token can see on bitbucket.org)";
            default ->
                lower.contains("branch")
                                && (lower.contains("not found")
                                        || lower.contains("does not exist")
                                        || lower.contains("no such"))
                        ? " (push " + p.head() + " first: api.git({op: \"push\", ref: \"" + p.head()
                                + "\", setUpstream: true}))"
                        : lower.contains("no changes")
                                ? " (" + p.head() + " has no commits that " + p.base() + " doesn't have)"
                                : lower.contains("already")
                                        ? " (a pull request from " + p.head() + " to " + p.base()
                                                + " may be open already)"
                                        : "";
        };
        return "Bitbucket Cloud refused the pull request (HTTP " + status + "): " + text + hint;
    }

    @Override
    public PullReader reader() {
        return BitbucketCloudReader.INSTANCE;
    }

    @Override
    public String reason(JsonNode answer, String raw) {
        return BitbucketCloudForge.words(answer, raw);
    }
}
