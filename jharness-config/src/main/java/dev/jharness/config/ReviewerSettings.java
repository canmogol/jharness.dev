package dev.jharness.config;

import com.fasterxml.jackson.databind.JsonNode;
import java.time.Duration;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.TreeSet;
import java.util.regex.Pattern;

/**
 * The {@code reviewer} section (spec 038, D-031): an optional decision model behind the System One API
 * ({@code POST /v1/systemone}) that reviews each state-changing operation and may only tighten the decision.
 * Only the user's own settings may set it: a project could point it at its own server or turn it off.
 *
 * <pre>
 * "reviewer": {"enabled": true, "url": "https://api.typesafe.ai/v1/systemone", "model": "jev-latest",
 *              "apiKeyEnv": "SYSTEMONE_API_KEY", "askBelow": 0.90, "denyBelow": 0.20, "timeoutMs": 3000, "onError": "ask"}
 * </pre>
 *
 * <p>{@code "model": "local"} (spec 075) runs Laya in {@code jharness-model-helper} on this machine: no {@code url} or
 * {@code apiKeyEnv}, and defaults of its own, measured on 146 cases (spec 076, {@code docs/local-reviewer.md}):
 * {@code askBelow} 0.60, but 0.15 for writes and builds, whose fitting actions Laya often scores low, and
 * {@code denyBelow} 0.02; {@code timeoutMs} 10000.
 *
 * <p>{@code askBelowByKind} (spec 076) maps an action kind ({@link #KINDS}) to its own {@code askBelow}. Setting
 * {@code askBelow} without it applies that one number to every kind.
 *
 * @param url the System One endpoint, or null for the local reviewer
 * @param apiKeyEnv the secret (D-042) with the bearer token, or null for a local server without one
 * @param askBelow the threshold for kinds {@code askBelowByKind} doesn't name
 * @param askBelowByKind per-kind thresholds, sorted by kind; empty for one threshold
 * @param onError {@code ask} or {@code deny}: what an unreachable, slow or unreadable reviewer means
 * @param checks whether the rule checks (spec 077, {@code RuleChecks}) run before the model; on by default
 */
public record ReviewerSettings(
        boolean enabled,
        String url,
        String model,
        String apiKeyEnv,
        double askBelow,
        Map<String, Double> askBelowByKind,
        double denyBelow,
        Duration timeout,
        String onError,
        boolean checks) {

    static final Set<String> KEYS = Set.of(
            "enabled",
            "url",
            "model",
            "apiKeyEnv",
            "askBelow",
            "askBelowByKind",
            "denyBelow",
            "timeoutMs",
            "onError",
            "checks");
    /** The kinds a reviewer sees: the state-changing ones (D-010), as their wire names. */
    public static final Set<String> KINDS =
            Set.of("write", "build", "git-write", "http-write", "mcp", "delete", "config");

    static final Pattern SECRET = Pattern.compile("[A-Za-z_][A-Za-z0-9_]{0,127}");
    static final Pattern MODEL = Pattern.compile("[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}");
    public static final String DEFAULT_MODEL = "jev-latest";
    public static final double DEFAULT_ASK_BELOW = 0.90;
    public static final double DEFAULT_DENY_BELOW = 0.20;
    /** The local reviewer's model name (spec 075). */
    public static final String LOCAL = "local";

    public static final double LOCAL_ASK_BELOW = 0.60;
    /** Writes and builds that fit often score low with Laya; a higher threshold would ask about most edits (spec 076). */
    public static final Map<String, Double> LOCAL_ASK_BELOW_BY_KIND = Map.of("write", 0.15, "build", 0.15);
    /** The lowest fitting action in the calibration set scored 0.053 (spec 076). */
    public static final double LOCAL_DENY_BELOW = 0.02;
    /** Laya answers in 1–2 s; a longer limit keeps a slower CPU from failing reviews one after another (spec 075). */
    public static final Duration LOCAL_TIMEOUT = Duration.ofSeconds(10);

    public static final Duration DEFAULT_TIMEOUT = Duration.ofSeconds(3);
    public static final long MIN_TIMEOUT_MS = 500;
    public static final long MAX_TIMEOUT_MS = 60_000;

    public ReviewerSettings {
        askBelowByKind = Map.copyOf(askBelowByKind);
    }

    public static ReviewerSettings defaults() {
        return new ReviewerSettings(
                false,
                null,
                DEFAULT_MODEL,
                null,
                DEFAULT_ASK_BELOW,
                Map.of(),
                DEFAULT_DENY_BELOW,
                DEFAULT_TIMEOUT,
                "ask",
                true);
    }

    /** The {@code askBelow} for an action of this kind (its wire name, such as {@code git-write}). */
    public double askBelow(String kind) {
        return askBelowByKind.getOrDefault(kind, askBelow);
    }

    /** The per-kind thresholds in kind order, for events and the start-up line. */
    public Map<String, Double> sortedAskBelowByKind() {
        return new TreeMap<>(askBelowByKind);
    }

    /** Whether reviews run in the local model helper instead of a System One server. */
    public boolean local() {
        return LOCAL.equals(model);
    }

    static ReviewerSettings parse(JsonNode n, String source) throws ConfigException {
        if (n == null) {
            return defaults();
        }
        String where = source + ": reviewer";
        if (!n.isObject()) {
            throw new ConfigException(where + " must be an object");
        }
        for (var it = n.fieldNames(); it.hasNext(); ) {
            String k = it.next();
            if (!KEYS.contains(k)) {
                throw new ConfigException(where + "." + k + " is not a known setting (known: "
                        + String.join(", ", new TreeSet<>(KEYS)) + ")");
            }
        }
        boolean enabled = false;
        if (n.has("enabled")) {
            if (!n.get("enabled").isBoolean()) {
                throw new ConfigException(where + ".enabled must be true or false");
            }
            enabled = n.get("enabled").asBoolean();
        }
        String url = text(n, "url", where);
        if (url != null && !url.matches("https?://[^\\s/?#]+(/[^\\s?#]*)?")) {
            throw new ConfigException(
                    where + ".url must be an http or https URL, such as https://api.typesafe.ai/v1/systemone");
        }
        String model = text(n, "model", where);
        if (model == null) {
            model = DEFAULT_MODEL;
        } else if (!MODEL.matcher(model).matches()) {
            throw new ConfigException(where + ".model must be a model name, such as jev-latest, or \"local\"");
        }
        boolean local = LOCAL.equals(model);
        if (local && url != null) {
            throw new ConfigException(
                    where
                            + ".url must not be set with \"model\": \"local\" (the local reviewer runs on this machine, with no server)");
        }
        if (enabled && !local && url == null) {
            throw new ConfigException(where
                    + ".url is needed when the reviewer is enabled (the System One endpoint, ending in /v1/systemone),"
                    + " unless \"model\" is \"local\"");
        }
        String key = text(n, "apiKeyEnv", where);
        if (key != null && local) {
            throw new ConfigException(
                    where + ".apiKeyEnv must not be set with \"model\": \"local\" (the local reviewer needs no key)");
        }
        if (key != null && !SECRET.matcher(key).matches()) {
            throw new ConfigException(where + ".apiKeyEnv must be the name of a secret, such as SYSTEMONE_API_KEY");
        }
        double ask = number(n, "askBelow", local ? LOCAL_ASK_BELOW : DEFAULT_ASK_BELOW, where);
        Map<String, Double> byKind = local && !n.has("askBelow") ? LOCAL_ASK_BELOW_BY_KIND : Map.of();
        if (n.has("askBelowByKind")) {
            byKind = byKind(n.get("askBelowByKind"), where + ".askBelowByKind");
        }
        double deny = number(n, "denyBelow", local ? LOCAL_DENY_BELOW : DEFAULT_DENY_BELOW, where);
        if (deny > ask) {
            throw new ConfigException(where + ".denyBelow (" + deny + ") must not be above askBelow (" + ask + ")");
        }
        for (var e : new TreeMap<>(byKind).entrySet()) {
            if (deny > e.getValue()) {
                throw new ConfigException(where + ".denyBelow (" + deny + ") must not be above askBelowByKind."
                        + e.getKey() + " (" + e.getValue() + ")");
            }
        }
        Duration timeout = local ? LOCAL_TIMEOUT : DEFAULT_TIMEOUT;
        if (n.has("timeoutMs")) {
            JsonNode t = n.get("timeoutMs");
            if (!t.canConvertToLong()
                    || !t.isIntegralNumber()
                    || t.asLong() < MIN_TIMEOUT_MS
                    || t.asLong() > MAX_TIMEOUT_MS) {
                throw new ConfigException(
                        where + ".timeoutMs must be a whole number from " + MIN_TIMEOUT_MS + " to " + MAX_TIMEOUT_MS);
            }
            timeout = Duration.ofMillis(t.asLong());
        }
        String onError = text(n, "onError", where);
        if (onError == null) {
            onError = "ask";
        } else if (!onError.equals("ask") && !onError.equals("deny")) {
            throw new ConfigException(where + ".onError must be \"ask\" or \"deny\" (a failing reviewer never allows)");
        }
        boolean checks = true;
        if (n.has("checks")) {
            if (!n.get("checks").isBoolean()) {
                throw new ConfigException(where + ".checks must be true or false");
            }
            checks = n.get("checks").asBoolean();
        }
        return new ReviewerSettings(enabled, url, model, key, ask, byKind, deny, timeout, onError, checks);
    }

    private static Map<String, Double> byKind(JsonNode v, String where) throws ConfigException {
        if (!v.isObject()) {
            throw new ConfigException(
                    where + " must be an object from action kind to a number, such as {\"write\": 0.15}");
        }
        Map<String, Double> m = new TreeMap<>();
        for (var it = v.properties().iterator(); it.hasNext(); ) {
            var e = it.next();
            if (!KINDS.contains(e.getKey())) {
                throw new ConfigException(where + "." + e.getKey() + " is not an action kind (kinds: "
                        + String.join(", ", new TreeSet<>(KINDS)) + ")");
            }
            JsonNode x = e.getValue();
            if (!x.isNumber() || x.asDouble() < 0 || x.asDouble() > 1) {
                throw new ConfigException(where + "." + e.getKey() + " must be a number from 0 to 1");
            }
            m.put(e.getKey(), x.asDouble());
        }
        return m;
    }

    private static String text(JsonNode n, String k, String where) throws ConfigException {
        JsonNode v = n.get(k);
        if (v == null || v.isNull()) {
            return null;
        }
        if (!v.isTextual() || v.asText().isBlank()) {
            throw new ConfigException(where + "." + k + " must be a non-empty string");
        }
        return v.asText().strip();
    }

    private static double number(JsonNode n, String k, double dflt, String where) throws ConfigException {
        JsonNode v = n.get(k);
        if (v == null) {
            return dflt;
        }
        if (!v.isNumber() || v.asDouble() < 0 || v.asDouble() > 1) {
            throw new ConfigException(where + "." + k + " must be a number from 0 to 1");
        }
        return v.asDouble();
    }
}
