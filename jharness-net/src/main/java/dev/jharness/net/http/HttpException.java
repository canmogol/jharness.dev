package dev.jharness.net.http;

/** An {@code api.http} or {@code api.fetch} call that failed after its request was checked (spec 016). */
public final class HttpException extends RuntimeException {

    private final int status;

    public HttpException(String message) {
        this(message, 0);
    }

    /** Spec 134: with the HTTP status that refused the request, such as GitHub's 401 or 403. */
    public HttpException(String message, int status) {
        super(message);
        this.status = status;
    }

    /** The HTTP status that refused the request, or 0. */
    public int status() {
        return status;
    }
}
