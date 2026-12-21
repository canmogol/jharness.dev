package dev.jharness.net.forge;

import com.fasterxml.jackson.databind.JsonNode;
import java.net.URI;
import java.net.http.HttpRequest;
import java.time.Duration;
import java.util.Set;

/**
 * Spec 172 (D-208): one git host product's pull request API. {@link Forges} picks the adapter from the remote's host;
 * {@link ForgeClient} sends what the adapter builds, through the session's client (the egress proxy and its rules), and
 * turns the answer into {@code api.git({op: "pr"})}'s result. An adapter knows only its own API: URL shapes, the API's
 * address, the auth header, the request body and the answers' words.
 *
 * <p>The token: {@code GitOperations} picks it by {@link ForgeRepo#target()}, the git host's key. It is sent only to
 * {@link #api(ForgeRepo)}, which an adapter derives from the git host by a fixed rule (the same host, or a fixed API host
 * for a known one, such as Bitbucket Cloud's {@code api.bitbucket.org} for {@code bitbucket.org}), never from a project,
 * an answer or a redirect; {@link ForgeClient} refuses a request whose address isn't that API's.
 */
public interface Forge {

    /**
     * The kind as {@code git.hosts} names it: {@code github}, {@code gitlab}, {@code gitea}, {@code forgejo},
     * {@code bitbucket} (Cloud) or {@code bitbucket-datacenter}.
     */
    String kind();

    /** The product, for messages: {@code GitHub}, {@code GitLab}. */
    String product();

    /** What the product calls it: {@code pull request} or {@code merge request}. */
    default String noun() {
        return "pull request";
    }

    /** How the product writes a number: {@code #7}, or GitLab's {@code !7}. */
    default String reference(int number) {
        return "#" + number;
    }

    /** The hosts this adapter serves without a {@code git.hosts} entry, such as {@code github.com}. */
    Set<String> builtInHosts();

    /**
     * The repository a remote on one of this adapter's hosts names.
     *
     * @throws IllegalArgumentException naming the remote shapes this product needs, such as {@code https://HOST/OWNER/REPO}
     */
    ForgeRepo repository(GitRemote remote);

    /** The API's base for this repository's host, such as {@code https://api.github.com} or {@code https://HOST/api/v4}. */
    URI api(ForgeRepo repo);

    /** Whether {@code draft: true} can be honoured. */
    boolean drafts();

    /** Why a draft can't be opened and what to do instead; only asked when {@link #drafts()} is false. */
    default String noDrafts() {
        return product() + " can't open a draft " + noun() + "; open it without draft";
    }

    /** The token's permissions, short, for a refused token: {@code Pull requests: read and write}. */
    String permissions();

    /** One sentence on what the token needs, for the message that says how to map one. */
    String tokenNeeds();

    /**
     * The request: under {@code api} (the API base, which tests point at a local server), with the auth header this
     * product takes and the body.
     */
    HttpRequest request(URI api, ForgeRepo repo, Proposal p, String token, Duration timeout);

    /**
     * The answer to a successful request: the number, the web URL and whether it is a draft; null when {@code status} isn't
     * this API's success.
     */
    Opened opened(int status, JsonNode answer, ForgeRepo repo, Proposal p);

    /** A refusal in words: the product's reason, with a hint for the usual cases. {@code source} names the token's key, never the token. */
    String refused(int status, JsonNode answer, String raw, ForgeRepo repo, Proposal p, String source);

    /**
     * Spec 173: what the result says when {@code draft: true} was asked and the answer says the pull request isn't one
     * (a server too old for drafts can ignore the field).
     */
    default String draftDropped() {
        return product() + " opened it ready for review, not as a draft";
    }

    /**
     * Spec 173: the {@code Authorization} header value git sends with this host's token over https (spec 134 scopes it
     * to the remote's URL). Most hosts take Basic with any user name; Bitbucket wants its own.
     */
    default String gitAuthorization(String token) {
        return "Basic " + basic("x-access-token", token);
    }

    /** {@code user:token} in Base64, for a Basic header. */
    static String basic(String user, String token) {
        return java.util.Base64.getEncoder()
                .encodeToString((user + ":" + token).getBytes(java.nio.charset.StandardCharsets.UTF_8));
    }

    /** Spec 200: how this product's pull requests are read ({@code prList}, {@code prView}). */
    PullReader reader();

    /** Spec 200: the product's words in a refusal's answer: its message, or the body cut short. */
    default String reason(JsonNode answer, String raw) {
        String m = answer.path("message").asText("");
        return m.isBlank() ? ForgeClient.cut(raw) : ForgeClient.cut(m);
    }

    /** A pull request that was opened. */
    record Opened(int number, String url, boolean draft) {}
}
