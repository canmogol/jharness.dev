package dev.jharness.agent;

import com.fasterxml.jackson.databind.JsonNode;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Spec 171 (D-207): a failed model request in plain words, for the terminal, the browser and {@code -p}. It names the
 * profile and the server ({@code qwen3.5-9b-mlx at localhost:1234}), says what happened per cause, and keeps the status
 * or exception in parentheses for experts.
 */
public final class ModelTrouble {

    private ModelTrouble() {}

    /** The reason of a request offline mode refused. */
    static final String OFFLINE = "offline";

    private static final Pattern HTTP = Pattern.compile("HTTP ([0-9]{3})");
    /** The server's own words after the status, in a provider's message ({@code … returned HTTP 404: no such model}). */
    private static final Pattern SAID =
            Pattern.compile("returned HTTP [0-9]{3}: (.*?)(?: \\(gave up after [0-9]+ attempts\\))?$", Pattern.DOTALL);

    /** {@code PROFILE at SERVER}, or the one that is known; {@code the model} when neither is. */
    public static String who(String profile, String server) {
        boolean p = profile != null && !profile.isBlank();
        boolean s = server != null && !server.isBlank();
        if (p && s) {
            return profile + " at " + server;
        }
        return p ? profile : s ? "the model at " + server : "the model";
    }

    /** What happened, after the name: {@code isn't answering properly (HTTP 502)}. */
    public static String what(String reason, String message) {
        String r = reason == null ? "" : reason;
        Matcher m = HTTP.matcher(r);
        if (m.matches()) {
            int code = Integer.parseInt(m.group(1));
            String said = said(message);
            String paren = " (HTTP " + code + (said.isEmpty() || code >= 500 || code == 429 ? "" : ": " + said) + ")";
            return switch (code) {
                case 429 -> "is rate limiting requests" + paren;
                case 529 -> "is overloaded" + paren;
                case 500 -> "had an internal error" + paren;
                case 408 -> "timed out the request" + paren;
                case 401, 403 -> "refused the API key" + paren;
                case 404 -> "doesn't know this model or address" + paren;
                default -> code >= 500 ? "isn't answering properly" + paren : "refused the request" + paren;
            };
        }
        if (r.startsWith("connection: ")) {
            String x = r.substring("connection: ".length());
            return switch (x) {
                case "ConnectException" -> "can't be reached; is the server running? (connection refused)";
                case "HttpConnectTimeoutException" -> "didn't accept a connection in time (" + x + ")";
                case "HttpTimeoutException" -> "didn't answer within responseTimeout (" + x + ")";
                default -> "can't be reached (" + x + ")";
            };
        }
        if (r.startsWith("unreachable: ")) {
            // Spec 163: the egress proxy couldn't connect to the server.
            String x = r.substring("unreachable: ".length());
            return x.equalsIgnoreCase("connection refused")
                    ? "can't be reached; is the server running? (connection refused)"
                    : "can't be reached (" + x + ")";
        }
        if (r.equals(OFFLINE)) {
            return "isn't allowed in offline mode, which reaches only models on this machine or a private IP address,"
                    + " and hosts an allow rule names";
        }
        if (r.equals("stalled")) {
            return "stopped sending for longer than responseTimeout (stream stalled)";
        }
        if (r.startsWith("stream")) {
            String x = r.startsWith("stream: ") ? r.substring("stream: ".length()) : "stream error";
            return "cut the reply off (" + x + ")";
        }
        return r.isEmpty() ? "failed" : "failed (" + r + ")";
    }

    /** The server's words in a provider's message, cut to one short line; empty when there are none. */
    static String said(String message) {
        if (message == null) {
            return "";
        }
        Matcher m = SAID.matcher(message.strip());
        if (!m.find()) {
            return "";
        }
        String s = m.group(1).strip().replaceAll("\\s+", " ");
        return s.length() > 80 ? s.substring(0, 80) + "…" : s;
    }

    /** The cause of a {@code model.retry} or {@code model.error} body: {@code qwen at localhost:1234 isn't answering properly (HTTP 502)}. */
    public static String cause(JsonNode body) {
        return who(body.path("profile").asText(""), body.path("server").asText("")) + " "
                + what(body.path("reason").asText(""), body.path("message").asText(""));
    }

    /**
     * Spec 186 (release test round 3 F-05): the cause's short form for a narrow waiting line, the name and the status
     * only: {@code qwen at localhost:1234 (HTTP 502)}, {@code local at 127.0.0.1:9 (connection refused)}.
     */
    public static String shortCause(JsonNode body) {
        return who(body.path("profile").asText(""), body.path("server").asText("")) + " (" + status(body) + ")";
    }

    /** The status for experts at the end of {@link #what}, without its parentheses; {@code what} itself when it has none. */
    public static String status(JsonNode body) {
        String w = what(body.path("reason").asText(""), body.path("message").asText(""));
        int open = w.lastIndexOf(" (");
        return w.endsWith(")") && open >= 0 ? w.substring(open + 2, w.length() - 1) : w;
    }

    /** Seconds, rounded up: {@code 2 s}. */
    static String seconds(long ms) {
        return Math.max(0, (ms + 999) / 1000) + " s";
    }

    /**
     * A {@code model.retry} as one line: {@code qwen at localhost:1234 isn't answering properly (HTTP 502); trying again in 2 s
     * (attempt 3 of 5)}; a wait the server asked for says so.
     */
    public static String retryLine(JsonNode body) {
        long ms = body.path("waitMs").asLong();
        return cause(body) + "; trying again in " + seconds(ms)
                + (body.path("fromServer").asBoolean(false) ? ", as it asks" : "") + " (attempt "
                + body.path("attempt").asInt() + " of " + body.path("attempts").asInt() + ")";
    }

    /**
     * A {@code model.error} that ended a turn, as a sentence: {@code qwen at localhost:1234 isn't answering properly (HTTP 502),
     * after 5 attempts.} An error that no request caused (a missing key) is its own message.
     */
    public static String failed(JsonNode body) {
        if (!body.has("reason")) {
            String m = body.path("message").asText("the model failed").strip();
            return m.isEmpty()
                    ? "The model failed."
                    : Character.toUpperCase(m.charAt(0)) + m.substring(1) + (m.endsWith(".") ? "" : ".");
        }
        int n = body.path("attempts").asInt(1);
        return cause(body) + (n > 1 ? ", after " + n + " attempts." : ".");
    }
}
