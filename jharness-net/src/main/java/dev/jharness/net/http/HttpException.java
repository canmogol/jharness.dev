package dev.jharness.net.http;

/** An {@code api.http} or {@code api.fetch} call that failed after its request was checked (spec 016). */
public final class HttpException extends RuntimeException {

    private final int status;
    private final boolean deadline;

    public HttpException(String message) {
        this(message, 0);
    }

    /** Spec 134: with the HTTP status that refused the request, such as GitHub's 401 or 403. */
    public HttpException(String message, int status) {
        this(message, status, false);
    }

    private HttpException(String message, int status, boolean deadline) {
        super(message);
        this.status = status;
        this.deadline = deadline;
    }

    /** Spec 200 review N2: the call's own deadline passed; only the code that keeps the deadline makes one. */
    public static HttpException deadline(String message) {
        return new HttpException(message, 0, true);
    }

    /** Whether this is the call's own deadline passing ({@link #deadline}), not a failure whose words mention a timeout. */
    public boolean pastDeadline() {
        return deadline;
    }

    /** The HTTP status that refused the request, or 0. */
    public int status() {
        return status;
    }
}
