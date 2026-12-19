package dev.jharness.net.forge;

import java.net.URI;
import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;

import com.fasterxml.jackson.databind.JsonNode;

/**
 * Spec 200: one product's calls for reading pull requests, for {@code api.git({op: "prList"})} and
 * {@code api.git({op: "prView"})}. A reader builds paths under its read base and reads each answer; {@link ForgeClient}
 * sends the requests, checks each one is under the read base, caps the answers and shapes the result.
 *
 * <p>The read base is on the same host as {@link Forge#api(ForgeRepo)}, by the same fixed rule, so the token goes where
 * it already goes for {@code pr}. A value taken from an answer and put in a later path (a commit SHA, a pipeline id) is
 * checked first ({@link #sha}, {@link #id}).
 */
public interface PullReader {

    /** A commit SHA as hosts write it. */
    Pattern SHA = Pattern.compile("[0-9a-f]{7,64}");

    /** One follow-up GET of a view: a name for {@link #read} and the path (with its query) under the read base. */
    record Call(String name, String path) {}

    /** The base every read path is under; by default the adapter's API. */
    default URI base(Forge f, ForgeRepo repo) {
        return f.api(repo);
    }

    /** Review F6: the one percent-encoded part this reader puts in a path (GitLab's project id), or null for none. */
    default String encoded(ForgeRepo repo) {
        return null;
    }

    /** The headers of a GET: Accept and the like, and the token's header when {@code token} isn't null. */
    Map<String, String> headers(String token);

    /** The open pull requests, newest first, one page of {@code max}. */
    String list(ForgeRepo repo, int max);

    /** The pull requests in a list answer. */
    List<PullView.Listed> listed(JsonNode answer);

    /** One pull request. */
    String view(ForgeRepo repo, int number);

    /** Reads the pull request's answer into {@code v}. */
    void viewed(JsonNode answer, PullView v);

    /** The follow-up calls for checks, reviews and mergeability, after {@link #viewed}. */
    List<Call> more(ForgeRepo repo, PullView v);

    /** Reads a follow-up answer into {@code v}. */
    void read(String call, JsonNode answer, PullView v);

    /**
     * Review F8: a call to make after {@code done}, read from its answer and its {@code Link} header (GitHub's last page
     * of reviews), or null. The path is the reader's own; only a page number is taken from the header.
     */
    default Call next(Call done, JsonNode answer, String link, ForgeRepo repo, PullView v) {
        return null;
    }

    /** {@code s} if it is a commit SHA, else null: an answer's value never goes into a path unchecked. */
    static String sha(String s) {
        return s != null && SHA.matcher(s).matches() ? s : null;
    }

    /** {@code n} if it is a positive id, else -1. */
    static long id(JsonNode n) {
        return n != null && n.canConvertToLong() && n.isIntegralNumber() && n.asLong() > 0 ? n.asLong() : -1;
    }
}
