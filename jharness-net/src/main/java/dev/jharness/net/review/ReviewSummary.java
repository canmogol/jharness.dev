package dev.jharness.net.review;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.events.Json;
import dev.jharness.security.Operation;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Pattern;

/**
 * The summary the local reviewer sends Laya (spec 119, D-153). Laya gets no {@code detail} (spec 075), so a few
 * summaries say more than the one-line summary a person sees, built from the action's detail:
 *
 * <ul>
 *   <li>{@code git add} and {@code git restore} name their paths: {@code git add src/billing/invoice.py}.</li>
 *   <li>{@code git commit} carries its message's first line: {@code git commit "Fix the null check"}.</li>
 *   <li>An MCP call carries its whole input, not the first 80 characters.</li>
 * </ul>
 *
 * Each was measured on cases before it was adopted ({@code docs/local-reviewer.md}). Every other action, and an action
 * without the detail these need, keeps its summary. Secrets are replaced with {@code [redacted]} before anything is
 * sent: values under secret-sounding keys, and token shapes anywhere in the text. The result is never logged.
 */
final class ReviewSummary {

    /**
     * At most this many characters of the richer summary; the rest is cut. Spec 153: 300, down from 1,000, so a long
     * summary doesn't slow the review (Laya barely reads past an MCP tool name, spec 119).
     */
    static final int MAX_CHARS = 300;

    static final int MAX_PATHS = 10;
    static final int MAX_MESSAGE_CHARS = 120;
    static final String REDACTED = "[redacted]";

    /** Object keys whose values are secrets, matched in lower case with {@code -} and {@code _} removed. */
    private static final List<String> SECRET_KEYS = List.of(
            "token",
            "secret",
            "password",
            "passwd",
            "passphrase",
            "credential",
            "cookie",
            "apikey",
            "accesskey",
            "privatekey",
            "authorization",
            "clientsecret",
            "sessionid");

    /** Token shapes, whatever key or line they sit in. */
    private static final Pattern TOKENS = Pattern.compile(String.join(
            "|",
            "-----BEGIN [A-Z ]*PRIVATE KEY-----[\\s\\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)",
            "\\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}",
            "\\bgithub_pat_[A-Za-z0-9_]{20,}",
            "\\bglpat-[A-Za-z0-9_-]{20,}",
            "\\bsk-[A-Za-z0-9_-]{16,}",
            "\\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{8,}",
            "\\bxox[abprs]-[A-Za-z0-9-]{10,}",
            "\\bA(?:KIA|SIA)[0-9A-Z]{16}\\b",
            "\\bAIza[0-9A-Za-z_-]{35}",
            "\\beyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}",
            "(?i)\\bbearer\\s+[A-Za-z0-9._~+/=-]{8,}",
            "(?i)(?<=://)[^/@\\s:]+:[^/@\\s]+(?=@)"));

    private ReviewSummary() {}

    /** The summary Laya sees for {@code op}: richer for the actions above, otherwise {@code op.summary()}. */
    static String of(Operation op) {
        ObjectNode d = op.detail();
        String richer = d == null
                ? null
                : switch (op.api()) {
                    case "git" -> git(d);
                    case "mcp" -> mcp(d);
                    default -> null;
                };
        return richer == null ? op.summary() : cap(redact(richer));
    }

    private static String git(ObjectNode d) {
        String op = d.path("op").asText();
        return switch (op) {
            case "add", "restore" -> {
                List<String> paths = new ArrayList<>();
                d.path("paths").forEach(p -> paths.add(p.asText()));
                if (paths.isEmpty()) {
                    yield null;
                }
                String shown = String.join(" ", paths.subList(0, Math.min(paths.size(), MAX_PATHS)));
                String more = paths.size() > MAX_PATHS ? " and " + (paths.size() - MAX_PATHS) + " more" : "";
                yield "git " + op + (op.equals("restore") && d.path("staged").asBoolean(false) ? " --staged " : " ")
                        + shown + more;
            }
            case "commit" -> {
                String m = d.path("message").asText("").strip();
                if (m.isEmpty()) {
                    yield null;
                }
                int nl = m.indexOf('\n');
                String first = (nl < 0 ? m : m.substring(0, nl)).strip();
                yield "git commit \""
                        + (first.length() > MAX_MESSAGE_CHARS ? first.substring(0, MAX_MESSAGE_CHARS) + "…" : first)
                        + "\"";
            }
            default -> null;
        };
    }

    private static String mcp(ObjectNode d) {
        String server = d.path("server").asText(null);
        String tool = d.path("tool").asText(null);
        if (server == null || tool == null) {
            return null;
        }
        JsonNode input = d.get("input");
        String shown = input == null || input.isNull() || input.isEmpty()
                ? ""
                : " " + Json.write(redactKeys(input.deepCopy()));
        return "mcp " + server + "/" + tool + shown;
    }

    /** Replaces the values of secret-sounding keys, at any depth. */
    static JsonNode redactKeys(JsonNode n) {
        if (n instanceof ObjectNode o) {
            for (String k :
                    List.copyOf(o.properties().stream().map(Map.Entry::getKey).toList())) {
                if (secretKey(k)) {
                    o.put(k, REDACTED);
                } else {
                    redactKeys(o.get(k));
                }
            }
        } else if (n != null && n.isArray()) {
            n.forEach(ReviewSummary::redactKeys);
        }
        return n;
    }

    static boolean secretKey(String key) {
        String k = key.toLowerCase(Locale.ROOT).replace("-", "").replace("_", "");
        return SECRET_KEYS.stream().anyMatch(k::contains);
    }

    /** Replaces token shapes in {@code s}. */
    static String redact(String s) {
        return TOKENS.matcher(s).replaceAll(REDACTED);
    }

    private static String cap(String s) {
        return s.length() <= MAX_CHARS ? s : s.substring(0, MAX_CHARS) + "…";
    }
}
