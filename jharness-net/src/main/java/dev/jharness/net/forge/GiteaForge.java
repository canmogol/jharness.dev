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
 * Spec 172: Gitea and Forgejo, whose APIs are the same here: {@code POST /api/v1/repos/OWNER/REPO/pulls}, the token as
 * {@code Authorization: token TOKEN}. Their create option has no draft field: a pull request is a draft ("work in
 * progress") when its title starts with one of the instance's {@code WORK_IN_PROGRESS_PREFIXES}, {@code WIP:} and
 * {@code [WIP]} by default. As the prefixes are the instance's to set, {@code draft: true} is refused with that advice.
 */
public final class GiteaForge implements Forge {

    public static final GiteaForge GITEA = new GiteaForge("gitea", "Gitea", Set.of());
    /** Codeberg runs Forgejo. */
    public static final GiteaForge FORGEJO = new GiteaForge("forgejo", "Forgejo", Set.of("codeberg.org"));

    private static final Pattern NAME = Pattern.compile("[A-Za-z0-9_.-]{1,100}");

    private final String kind;
    private final String product;
    private final Set<String> hosts;

    private GiteaForge(String kind, String product, Set<String> hosts) {
        this.kind = kind;
        this.product = product;
        this.hosts = Set.copyOf(hosts);
    }

    @Override
    public String kind() {
        return kind;
    }

    @Override
    public String product() {
        return product;
    }

    @Override
    public Set<String> builtInHosts() {
        return hosts;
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
        return URI.create("https://" + repo.host() + "/api/v1");
    }

    @Override
    public boolean drafts() {
        return false;
    }

    @Override
    public String noDrafts() {
        return product
                + "'s API has no draft pull requests: it shows one as work in progress when its title starts with one of the"
                + " instance's prefixes (WIP: or [WIP] by default). Open it without draft, with a title such as \"WIP: …\" if it isn't ready";
    }

    @Override
    public String permissions() {
        return "the write:repository scope";
    }

    @Override
    public String tokenNeeds() {
        return "A " + product + " access token needs the write:repository scope.";
    }

    @Override
    public HttpRequest request(URI api, ForgeRepo repo, Proposal p, String token, Duration timeout) {
        ObjectNode body =
                Json.object().put("title", p.title()).put("head", p.head()).put("base", p.base());
        if (p.body() != null) {
            body.put("body", p.body());
        }
        return HttpRequest.newBuilder(ForgeClient.under(
                        api, "/repos/" + repo.path().get(0) + "/" + repo.path().get(1) + "/pulls"))
                .timeout(timeout)
                .header("Accept", "application/json")
                .header("Authorization", "token " + token)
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
                answer.path("draft").asBoolean(false));
    }

    @Override
    public String refused(int status, JsonNode answer, String raw, ForgeRepo repo, Proposal p, String source) {
        String message = answer.path("message").asText("");
        String text = message.isBlank() ? ForgeClient.cut(raw) : ForgeClient.cut(message);
        String lower = text.toLowerCase(Locale.ROOT);
        String r = repo.fullName();
        String hint = switch (status) {
            case 401 ->
                " (" + source
                        + " was refused: it may have expired or been revoked. The user (not the agent) puts a new token in"
                        + " ~/.jharness/secrets (mode 0600) or the environment, then restarts JHarness, which reads secrets only at start)";
            case 403 ->
                " (" + source + " can't open pull requests on " + r
                        + ": the token needs the write:repository scope and write access"
                        + " to " + r + ". The user (not the agent) changes the token on " + product
                        + ", or maps another token to " + repo.host() + "/"
                        + r + " in git.credentials in ~/.jharness/settings.json and restarts JHarness)";
            case 404 ->
                lower.contains("branch") || lower.contains("head")
                        ? " (push " + p.head() + " first: api.git({op: \"push\", ref: \"" + p.head()
                                + "\", setUpstream: true}))"
                        : " (no repository " + r + " the token can see on " + repo.host() + ", or no branch " + p.head()
                                + " there: push it first)";
            case 409 -> " (a pull request from " + p.head() + " to " + p.base() + " is already open)";
            case 423 -> " (" + r + " is archived)";
            default -> "";
        };
        return product + " refused the pull request (HTTP " + status + "): " + text + hint;
    }

    @Override
    public PullReader reader() {
        return GiteaReader.INSTANCE;
    }
}
