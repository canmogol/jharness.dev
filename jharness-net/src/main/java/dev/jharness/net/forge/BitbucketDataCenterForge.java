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
 * Spec 173 (D-228): Bitbucket Data Center on a host the user names {@code bitbucket-datacenter} in {@code git.hosts}.
 * Remotes are {@code https://HOST/scm/PROJECT/REPO.git} and {@code ssh://git@HOST:7999/PROJECT/REPO.git} (or scp-like);
 * the repository is {@code [PROJECT, REPO]} without {@code scm}. {@code POST /rest/api/latest/projects/PROJECT/repos/REPO/pull-requests}
 * with {@code fromRef} and {@code toRef}; an HTTP access token (personal, project or repository) as a bearer token, for the
 * API and for git over https. Drafts are the body's {@code draft} field, which Data Center has since 8.18.
 */
public final class BitbucketDataCenterForge implements Forge {

    public static final BitbucketDataCenterForge INSTANCE = new BitbucketDataCenterForge();
    /** A project key, or {@code ~USER} for a personal project. */
    private static final Pattern PROJECT = Pattern.compile("~?[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}");
    /** A repository slug. */
    private static final Pattern SLUG = Pattern.compile("[A-Za-z0-9_.-]{1,128}");

    private BitbucketDataCenterForge() {}

    @Override
    public String kind() {
        return "bitbucket-datacenter";
    }

    @Override
    public String product() {
        return "Bitbucket Data Center";
    }

    @Override
    public Set<String> builtInHosts() {
        return Set.of();
    }

    @Override
    public ForgeRepo repository(GitRemote remote) {
        List<String> p = remote.path();
        // git over https is under /scm/; ssh (port 7999 by default) is the project and repository only.
        List<String> repo = remote.scheme().equals("https")
                ? p.size() == 3 && p.getFirst().equals("scm") ? p.subList(1, 3) : List.of()
                : p.size() == 2 ? p : List.of();
        if (repo.size() != 2
                || !PROJECT.matcher(repo.get(0)).matches()
                || !SLUG.matcher(repo.get(1)).matches()) {
            throw new IllegalArgumentException("Bitbucket Data Center pull requests need a https://" + remote.webHost()
                    + "/scm/PROJECT/REPO.git or ssh://git@" + remote.host()
                    + ":7999/PROJECT/REPO.git remote (one under a path such as"
                    + " https://HOST/bitbucket/scm/… isn't supported)");
        }
        return new ForgeRepo(remote.webHost(), repo);
    }

    @Override
    public URI api(ForgeRepo repo) {
        return URI.create("https://" + repo.host() + "/rest/api/latest");
    }

    @Override
    public boolean drafts() {
        return true;
    }

    @Override
    public String draftDropped() {
        return "Bitbucket Data Center opened it ready for review: draft pull requests need version 8.18 or later";
    }

    @Override
    public String permissions() {
        return "Repository write permission";
    }

    @Override
    public String tokenNeeds() {
        return "A Bitbucket Data Center HTTP access token (personal, project or repository) needs Repository write permission.";
    }

    @Override
    public String gitAuthorization(String token) {
        return "Bearer " + token;
    }

    private static ObjectNode ref(ObjectNode into, String field, String branch, ForgeRepo repo) {
        ObjectNode r = into.putObject(field).put("id", "refs/heads/" + branch);
        r.putObject("repository")
                .put("slug", repo.path().get(1))
                .putObject("project")
                .put("key", repo.path().get(0));
        return r;
    }

    @Override
    public HttpRequest request(URI api, ForgeRepo repo, Proposal p, String token, Duration timeout) {
        ObjectNode body = Json.object().put("title", p.title());
        if (p.body() != null) {
            body.put("description", p.body());
        }
        ref(body, "fromRef", p.head(), repo);
        ref(body, "toRef", p.base(), repo);
        if (p.draft()) {
            body.put("draft", true);
        }
        return HttpRequest.newBuilder(ForgeClient.under(
                        api,
                        "/projects/" + repo.path().get(0) + "/repos/"
                                + repo.path().get(1) + "/pull-requests"))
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
                answer.path("links").path("self").path(0).path("href").asText(""),
                answer.path("draft").asBoolean(false));
    }

    /** Data Center's errors: {@code {"errors": [{"context", "message", "exceptionName"}]}}. */
    static String words(JsonNode answer, String raw) {
        StringBuilder b = new StringBuilder();
        answer.path("errors").forEach(e -> {
            if (e.path("message").isTextual()) {
                b.append(b.isEmpty() ? "" : "; ").append(e.path("message").asText());
            }
        });
        return b.isEmpty() ? ForgeClient.cut(raw) : ForgeClient.cut(b.toString());
    }

    /** The exception names in the answer, in lower case, to tell its 409s apart. */
    private static String exceptions(JsonNode answer) {
        StringBuilder b = new StringBuilder();
        answer.path("errors")
                .forEach(e -> b.append(e.path("exceptionName").asText("")).append(' '));
        return b.toString().toLowerCase(Locale.ROOT);
    }

    @Override
    public String refused(int status, JsonNode answer, String raw, ForgeRepo repo, Proposal p, String source) {
        String text = words(answer, raw);
        String lower = text.toLowerCase(Locale.ROOT);
        String ex = exceptions(answer);
        String r = repo.fullName();
        String push =
                " (push " + p.head() + " first: api.git({op: \"push\", ref: \"" + p.head() + "\", setUpstream: true}))";
        String hint = switch (status) {
            // Data Center answers 401 both for a token it doesn't take and for one without the permission.
            case 401, 403 ->
                " (" + source + " was refused, or can't open pull requests on " + r
                        + ": it may have expired or been revoked,"
                        + " and it needs Repository write permission. The user (not the agent) puts a new token in ~/.jharness/secrets (mode 0600)"
                        + " or the environment, or maps another token to " + repo.host() + "/"
                        + repo.path().getFirst() + " in git.credentials in"
                        + " ~/.jharness/settings.json, then restarts JHarness, which reads settings and secrets only at start)";
            case 404 ->
                lower.contains("branch") || lower.contains("ref")
                        ? push
                        : " (no repository " + r + " the token can see on " + repo.host() + ", or no branch " + p.head()
                                + " there: push it first)";
            case 409 ->
                ex.contains("duplicatepullrequest") || lower.contains("already exists")
                        ? " (a pull request from " + p.head() + " to " + p.base() + " is already open)"
                        : ex.contains("emptypullrequest") || lower.contains("up-to-date")
                                ? " (" + p.base() + " already has every commit of " + p.head() + ")"
                                : lower.contains("archived") ? " (" + r + " is archived)" : "";
            default ->
                p.draft() && lower.contains("draft")
                        ? " (draft pull requests need Bitbucket Data Center 8.18 or later; open it without draft)"
                        : "";
        };
        return "Bitbucket Data Center refused the pull request (HTTP " + status + "): " + text + hint;
    }

    @Override
    public PullReader reader() {
        return BitbucketDataCenterReader.INSTANCE;
    }

    @Override
    public String reason(JsonNode answer, String raw) {
        return BitbucketDataCenterForge.words(answer, raw);
    }
}
