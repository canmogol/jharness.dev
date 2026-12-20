package dev.jharness.net.forge;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.events.Json;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpRequest;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * Spec 172: GitLab, gitlab.com and self-managed. {@code POST /api/v4/projects/:id/merge_requests} with the project's
 * URL-encoded path as {@code :id}, so subgroups work. The token goes in {@code PRIVATE-TOKEN}, which personal, group and
 * project access tokens all take. The API has no draft field on create; a draft is a title that starts with
 * {@code Draft:}, so this adds that prefix unless the title has one of GitLab's draft prefixes already.
 */
public final class GitLabForge implements Forge {

    public static final GitLabForge INSTANCE = new GitLabForge();
    public static final String HOST = "gitlab.com";
    /** GitLab's group, subgroup and project path names; {@code -} alone is its separator for web routes, never a name. */
    private static final Pattern NAME = Pattern.compile("[A-Za-z0-9_][A-Za-z0-9_.-]{0,254}");
    /** GitLab nests subgroups 20 deep. */
    static final int MAX_DEPTH = 21;
    /** Title prefixes GitLab reads as a draft (case-insensitive). */
    private static final List<String> DRAFT_PREFIXES = List.of("draft:", "[draft]", "(draft)");

    private GitLabForge() {}

    @Override
    public String kind() {
        return "gitlab";
    }

    @Override
    public String product() {
        return "GitLab";
    }

    @Override
    public String noun() {
        return "merge request";
    }

    @Override
    public String reference(int number) {
        return "!" + number;
    }

    @Override
    public Set<String> builtInHosts() {
        return Set.of(HOST);
    }

    @Override
    public ForgeRepo repository(GitRemote remote) {
        List<String> p = remote.path();
        if (p.size() < 2
                || p.size() > MAX_DEPTH
                || !p.stream().allMatch(s -> NAME.matcher(s).matches() && !s.endsWith("."))) {
            throw new IllegalArgumentException("merge requests need a https://" + remote.webHost()
                    + "/GROUP/PROJECT remote (subgroups" + " as GROUP/SUBGROUP/PROJECT)");
        }
        return new ForgeRepo(remote.webHost(), p);
    }

    @Override
    public URI api(ForgeRepo repo) {
        return URI.create("https://" + repo.host() + "/api/v4");
    }

    @Override
    public boolean drafts() {
        return true;
    }

    @Override
    public String permissions() {
        return "the api scope and the Developer role";
    }

    @Override
    public String tokenNeeds() {
        return "A GitLab personal, group or project access token needs the api scope and at least the Developer role on the project"
                + " (write_repository too for the push before it).";
    }

    /** The title GitLab gets: a draft starts with {@code Draft: } unless it already has a draft prefix. */
    static String title(Proposal p) {
        String lower = p.title().toLowerCase(Locale.ROOT);
        return p.draft() && DRAFT_PREFIXES.stream().noneMatch(lower::startsWith) ? "Draft: " + p.title() : p.title();
    }

    @Override
    public HttpRequest request(URI api, ForgeRepo repo, Proposal p, String token, Duration timeout) {
        ObjectNode body = Json.object()
                .put("source_branch", p.head())
                .put("target_branch", p.base())
                .put("title", title(p));
        if (p.body() != null) {
            body.put("description", p.body());
        }
        String id = URLEncoder.encode(repo.fullName(), StandardCharsets.UTF_8);
        return HttpRequest.newBuilder(ForgeClient.under(api, "/projects/" + id + "/merge_requests"))
                .timeout(timeout)
                .header("Accept", "application/json")
                .header("PRIVATE-TOKEN", token)
                .header("Content-Type", "application/json")
                .POST(ForgeClient.json(body))
                .build();
    }

    @Override
    public Opened opened(int status, JsonNode answer, ForgeRepo repo, Proposal p) {
        if (status != 201) {
            return null;
        }
        JsonNode draft = answer.has("draft") ? answer.get("draft") : answer.path("work_in_progress");
        return new Opened(answer.path("iid").asInt(0), answer.path("web_url").asText(""), draft.asBoolean(p.draft()));
    }

    /** GitLab's {@code message} is a string, a list, or an object of field to list; {@code error} is a string. */
    static String words(JsonNode answer, String raw) {
        JsonNode m = answer.path("message");
        StringBuilder b = new StringBuilder();
        if (m.isTextual()) {
            b.append(m.asText());
        } else if (m.isArray()) {
            m.forEach(x -> b.append(b.isEmpty() ? "" : "; ").append(x.asText()));
        } else if (m.isObject()) {
            m.properties().forEach(e -> {
                StringBuilder line = new StringBuilder(e.getKey());
                if (e.getValue().isArray()) {
                    e.getValue().forEach(x -> line.append(" ").append(x.asText()));
                } else {
                    line.append(" ").append(e.getValue().asText());
                }
                b.append(b.isEmpty() ? "" : "; ").append(line);
            });
        }
        if (b.isEmpty() && answer.path("error").isTextual()) {
            b.append(answer.path("error").asText());
            if (answer.path("error_description").isTextual()) {
                b.append(": ").append(answer.path("error_description").asText());
            }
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
                " (" + source + " can't open merge requests on " + r
                        + ": the token needs the api scope and at least the Developer"
                        + " role on the project. The user (not the agent) changes the token on GitLab, or maps another token to "
                        + repo.host()
                        + "/" + repo.path().getFirst()
                        + " in git.credentials in ~/.jharness/settings.json and restarts JHarness)";
            case 404 -> " (no project " + r + " the token can see on " + repo.host() + ")";
            case 409 -> " (a merge request from " + p.head() + " to " + p.base() + " is already open)";
            default ->
                lower.contains("source_branch") || lower.contains("source branch") && lower.contains("not exist")
                        ? " (push " + p.head() + " first: api.git({op: \"push\", ref: \"" + p.head()
                                + "\", setUpstream: true}))"
                        : lower.contains("already exists")
                                ? " (a merge request from " + p.head() + " to " + p.base() + " is already open)"
                                : "";
        };
        return "GitLab refused the merge request (HTTP " + status + "): " + text + hint;
    }

    @Override
    public PullReader reader() {
        return GitLabReader.INSTANCE;
    }

    @Override
    public String reason(JsonNode answer, String raw) {
        return GitLabForge.words(answer, raw);
    }
}
