package dev.jharness.net.http;

import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.net.forge.ForgeClient;
import dev.jharness.net.forge.ForgeRepo;
import dev.jharness.net.forge.GitHubForge;
import dev.jharness.net.forge.Proposal;
import java.net.URI;
import java.net.http.HttpClient;
import java.time.Duration;
import java.util.List;
import java.util.function.Supplier;

/**
 * Spec 114: opens a GitHub pull request on {@code github.com} through the REST API ({@code POST /repos/OWNER/REPO/pulls}).
 * Spec 172: the GitHub adapter ({@link GitHubForge}) behind {@link ForgeClient} does the work; this keeps spec 114's
 * entry point. The request goes through a client from {@link HttpClients}, so through the egress proxy and its network
 * rules, to {@code api.github.com} only. The token is sent as a bearer token and never appears in a result or an error.
 */
public final class GitHubPulls {

    /** The only host this sends to. */
    public static final URI API = GitHubForge.API;

    static final String API_VERSION = GitHubForge.API_VERSION;

    private final ForgeClient forges;

    /** A client for {@code base}; tests pass a local stand-in for {@code api.github.com}. */
    GitHubPulls(Supplier<HttpClient> client, URI base) {
        this.forges = new ForgeClient(client, api -> base);
    }

    /** What to open; names are checked by the caller ({@code GitOperations.pullRequest}). */
    public record Request(
            String owner, String repo, String title, String body, String base, String head, boolean draft) {}

    /**
     * Opens the pull request.
     *
     * @return {@code {"number": N, "url": "https://github.com/…/pull/N", "repository": "OWNER/REPO", "base": …, "head": …, "draft": …}}
     *     plus, as every other {@code api.git} result has them (spec 135, D-170), {@code "exitCode": 0}, an {@code "output"} line
     *     such as {@code "opened pull request #N: URL (HEAD → BASE)\n"}, {@code "truncated": false}, {@code "timedOut": false}
     *     and {@code "durationMs"}
     * @throws HttpException with GitHub's reason, readable, when it refuses
     */
    public ObjectNode create(Request r, String token, Duration timeout) {
        return create(r, token, "the token mapped to github.com", timeout);
    }

    /**
     * Spec 134: as {@link #create(Request, String, Duration)}; {@code source} says where the token came from, such as
     * {@code the token in GITHUB_TOKEN (git.credentials key "github.com/acme")}, for the 401 and 403 messages. Never the token.
     */
    public ObjectNode create(Request r, String token, String source, Duration timeout) {
        return forges.open(
                GitHubForge.INSTANCE,
                new ForgeRepo(GitHubForge.HOST, List.of(r.owner(), r.repo())),
                new Proposal(r.title(), r.body(), r.base(), r.head(), r.draft()),
                token,
                source,
                timeout);
    }
}
