package dev.jharness.config;

import com.fasterxml.jackson.databind.JsonNode;
import java.net.URI;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * The {@code model} and {@code models} sections: named profiles and the default (D-032), and the {@code instructions} lists
 * (spec 144, D-179): the top-level list and each profile's own, which replaces it for that profile.
 */
public final class ModelProfiles {

    private static final Set<String> KEYS = Set.of(
            "provider",
            "baseUrl",
            "model",
            "apiKeyEnv",
            "maxTokens",
            "notes",
            "retries",
            "retryMaxWait",
            "responseTimeout",
            "contextWindow",
            "promptCache",
            "price",
            "summaryTokens",
            "instructions",
            "compactAt",
            "compactBelowTier",
            "promptCacheTtl",
            "logBodies");

    /** Spec 144: the instruction files read when no list is set; {@code JHARNESS.md} is always read after them. */
    public static final List<String> DEFAULT_INSTRUCTIONS = List.of("AGENTS.md");
    /** Spec 144: the most entries one {@code instructions} list may have. */
    public static final int MAX_INSTRUCTIONS = 16;

    private final String defaultName;
    private final Map<String, ModelProfile> profiles;
    private final List<String> instructions;
    private final Map<String, List<String>> profileInstructions;
    private final boolean allBodies;

    private ModelProfiles(
            String defaultName,
            Map<String, ModelProfile> profiles,
            List<String> instructions,
            Map<String, List<String>> profileInstructions) {
        this(defaultName, profiles, instructions, profileInstructions, false);
    }

    private ModelProfiles(
            String defaultName,
            Map<String, ModelProfile> profiles,
            List<String> instructions,
            Map<String, List<String>> profileInstructions,
            boolean allBodies) {
        this.defaultName = defaultName;
        this.profiles = profiles;
        this.instructions = instructions;
        this.profileInstructions = profileInstructions;
        this.allBodies = allBodies;
    }

    /** Spec 206: {@code --log-model-bodies}: every profile's bodies are logged for this run, and the reviewer's. */
    public ModelProfiles logAllBodies() {
        Map<String, ModelProfile> on = new LinkedHashMap<>();
        profiles.forEach((k, v) -> on.put(k, v.withLogBodies(true)));
        return new ModelProfiles(defaultName, Collections.unmodifiableMap(on), instructions, profileInstructions, true);
    }

    /** Spec 206: whether {@code --log-model-bodies} is on for this run. */
    public boolean allBodiesLogged() {
        return allBodies;
    }

    public static ModelProfiles empty() {
        return new ModelProfiles(null, Map.of(), DEFAULT_INSTRUCTIONS, Map.of());
    }

    /**
     * Spec 144: the instruction files for a profile, as written in the settings: the profile's own list, else the top-level
     * {@code instructions}, else {@link #DEFAULT_INSTRUCTIONS}. A null or unknown name gets the top-level list.
     */
    public List<String> instructions(String profile) {
        List<String> own = profile == null ? null : profileInstructions.get(profile);
        return own != null ? own : instructions;
    }

    public Map<String, ModelProfile> all() {
        return profiles;
    }

    public String defaultName() {
        return defaultName;
    }

    /**
     * The profile with this name, or the default when {@code name} is null ({@code --model} unset).
     *
     * @throws ConfigException if the name is unknown or no default is set
     */
    public ModelProfile resolve(String name) throws ConfigException {
        String n = name != null ? name : defaultName;
        if (n == null) {
            throw new ConfigException(
                    "no model selected: set \"model\" in settings.json or pass a profile name" + known());
        }
        ModelProfile p = profiles.get(n);
        if (p == null) {
            throw new ConfigException("unknown model profile \"" + n + "\"" + known());
        }
        return p;
    }

    private String known() {
        return profiles.isEmpty()
                ? " (no profiles are defined in \"models\")"
                : " (known: " + String.join(", ", profiles.keySet()) + ")";
    }

    /** @param requireDefault false when checking one layer alone: its "model" may name a profile from another layer */
    static ModelProfiles parse(
            JsonNode model, JsonNode models, JsonNode instructions, String source, boolean requireDefault)
            throws ConfigException {
        Map<String, ModelProfile> out = new LinkedHashMap<>();
        Map<String, List<String>> own = new LinkedHashMap<>();
        if (models != null) {
            if (!models.isObject()) {
                throw new ConfigException(source + ": \"models\" must be an object");
            }
            for (Map.Entry<String, JsonNode> e : models.properties()) {
                out.put(e.getKey(), profile(e.getKey(), e.getValue(), source));
                JsonNode list = e.getValue().get("instructions");
                if (list != null) {
                    own.put(e.getKey(), instructionList(list, source + ": models." + e.getKey() + ".instructions"));
                }
            }
        }
        List<String> top =
                instructions == null ? DEFAULT_INSTRUCTIONS : instructionList(instructions, source + ": instructions");
        String def = null;
        if (model != null) {
            if (!model.isTextual()) {
                throw new ConfigException(source + ": \"model\" must be a profile name");
            }
            def = model.asText();
            if (requireDefault && !out.containsKey(def)) {
                throw new ConfigException(source + ": \"model\" names \"" + def + "\", which is not in \"models\"");
            }
        }
        return new ModelProfiles(def, Collections.unmodifiableMap(out), top, Collections.unmodifiableMap(own));
    }

    /**
     * Spec 144: an {@code instructions} list's shape: an array of at most {@link #MAX_INSTRUCTIONS} non-empty strings without
     * control characters. Whether each path may be read is checked when the files are read, where a bad one is a warning.
     */
    static List<String> instructionList(JsonNode n, String where) throws ConfigException {
        if (!n.isArray()) {
            throw new ConfigException(
                    where + ": expected a list of file paths relative to the workspace, such as [\"AGENTS.md\"]");
        }
        if (n.size() > MAX_INSTRUCTIONS) {
            throw new ConfigException(where + ": at most " + MAX_INSTRUCTIONS + " files");
        }
        List<String> l = new ArrayList<>();
        for (JsonNode x : n) {
            if (!x.isTextual()
                    || x.asText().isBlank()
                    || x.asText().length() > 1024
                    || x.asText().chars().anyMatch(Character::isISOControl)) {
                throw new ConfigException(
                        where + ": each entry is a file path relative to the workspace, such as \"AGENTS.md\"");
            }
            if (!l.contains(x.asText())) {
                l.add(x.asText());
            }
        }
        return List.copyOf(l);
    }

    /** True for key names that look like a secret value rather than a reference to one. */
    static boolean looksLikeSecret(String key) {
        String k = key.toLowerCase(Locale.ROOT);
        if (k.equals("apikeyenv") || k.equals("maxtokens") || k.equals("summarytokens")) {
            return false;
        }
        return k.contains("key") || k.contains("token") || k.contains("secret") || k.contains("password");
    }

    private static ModelProfile profile(String name, JsonNode n, String source) throws ConfigException {
        String where = source + ": models." + name;
        if (!name.matches("[A-Za-z0-9_.-]+")) {
            throw new ConfigException(where + ": profile names use letters, digits, '.', '_' and '-'");
        }
        if (!n.isObject()) {
            throw new ConfigException(where + " must be an object");
        }
        for (Map.Entry<String, JsonNode> kv : n.properties()) {
            if (looksLikeSecret(kv.getKey())) {
                throw new ConfigException(
                        where + "." + kv.getKey()
                                + ": secrets don't go in settings files; set \"apiKeyEnv\" to the name of an environment variable");
            }
            if (!KEYS.contains(kv.getKey())) {
                throw new ConfigException(
                        where + "." + kv.getKey() + " is not a known setting (known: " + String.join(", ", KEYS) + ")");
            }
        }
        String provider = text(n, "provider", where, true);
        String model = text(n, "model", where, true);
        String baseUrl = text(n, "baseUrl", where, false);
        String apiKeyEnv = text(n, "apiKeyEnv", where, false);
        String notes = text(n, "notes", where, false);
        int maxTokens = 8192;
        if (n.has("maxTokens")) {
            if (!n.get("maxTokens").canConvertToInt() || n.get("maxTokens").asInt() <= 0) {
                throw new ConfigException(where + ".maxTokens: expected a whole number above zero");
            }
            maxTokens = n.get("maxTokens").asInt();
        }
        int retries = ModelProfile.DEFAULT_RETRIES;
        if (n.has("retries")) {
            JsonNode r = n.get("retries");
            if (!r.isIntegralNumber() || r.asInt() < 0 || r.asInt() > ModelProfile.MAX_RETRIES) {
                throw new ConfigException(
                        where + ".retries: expected a whole number from 0 to " + ModelProfile.MAX_RETRIES);
            }
            retries = r.asInt();
        }
        java.time.Duration retryMaxWait = duration(
                n,
                "retryMaxWait",
                where,
                ModelProfile.DEFAULT_RETRY_MAX_WAIT,
                java.time.Duration.ofSeconds(1),
                ModelProfile.MAX_RETRY_MAX_WAIT,
                "1s",
                "10m");
        java.time.Duration responseTimeout = duration(
                n,
                "responseTimeout",
                where,
                ModelProfile.DEFAULT_RESPONSE_TIMEOUT,
                ModelProfile.MIN_RESPONSE_TIMEOUT,
                ModelProfile.MAX_RESPONSE_TIMEOUT,
                "5s",
                "30m");
        switch (provider) {
            case ModelProfile.OPENAI_COMPATIBLE -> {
                if (baseUrl == null) {
                    throw new ConfigException(
                            where + ".baseUrl is required for openai-compatible (e.g. http://localhost:11434/v1)");
                }
            }
            case ModelProfile.ANTHROPIC -> {
                if (baseUrl == null) {
                    baseUrl = "https://api.anthropic.com";
                }
                if (apiKeyEnv == null) {
                    apiKeyEnv = "ANTHROPIC_API_KEY";
                }
            }
            default ->
                throw new ConfigException(
                        where + ".provider=" + provider + ": expected openai-compatible or anthropic");
        }
        try {
            URI u = URI.create(baseUrl);
            if (!"http".equals(u.getScheme()) && !"https".equals(u.getScheme()) || u.getHost() == null) {
                throw new IllegalArgumentException();
            }
        } catch (IllegalArgumentException e) {
            throw new ConfigException(where + ".baseUrl=" + baseUrl + ": expected an http or https URL");
        }
        if (apiKeyEnv != null && !apiKeyEnv.matches("[A-Za-z_][A-Za-z0-9_]*")) {
            throw new ConfigException(where + ".apiKeyEnv must be an environment variable name, not a key");
        }
        int window = ModelProfile.defaultContextWindow(provider);
        if (n.has("contextWindow")) {
            JsonNode w = n.get("contextWindow");
            if (!w.isIntegralNumber()
                    || w.asLong() < ModelProfile.MIN_CONTEXT_WINDOW
                    || w.asLong() > ModelProfile.MAX_CONTEXT_WINDOW) {
                throw new ConfigException(where + ".contextWindow: expected a whole number of tokens from "
                        + ModelProfile.MIN_CONTEXT_WINDOW + " to " + ModelProfile.MAX_CONTEXT_WINDOW);
            }
            window = w.asInt();
        }
        int summary = ModelProfile.DEFAULT_SUMMARY_TOKENS;
        if (n.has("summaryTokens")) {
            JsonNode st = n.get("summaryTokens");
            if (!st.isIntegralNumber()
                    || st.asLong() < ModelProfile.MIN_SUMMARY_TOKENS
                    || st.asLong() > ModelProfile.MAX_SUMMARY_TOKENS) {
                throw new ConfigException(where + ".summaryTokens: expected a whole number of tokens from "
                        + ModelProfile.MIN_SUMMARY_TOKENS + " to " + ModelProfile.MAX_SUMMARY_TOKENS);
            }
            summary = st.asInt();
        }
        if (n.has("summaryTokens") && summary * 2 > window) {
            throw new ConfigException(
                    where + ".summaryTokens (" + summary + ") must be at most half of contextWindow (" + window + ")");
        }
        if (maxTokens >= window) {
            throw new ConfigException(
                    where + ".maxTokens (" + maxTokens + ") must be below contextWindow (" + window + ")");
        }
        boolean cache = ModelProfile.ANTHROPIC.equals(provider);
        if (n.has("promptCache")) {
            if (!n.get("promptCache").isBoolean()) {
                throw new ConfigException(where + ".promptCache: expected true or false");
            }
            if (!ModelProfile.ANTHROPIC.equals(provider)) {
                throw new ConfigException(
                        where
                                + ".promptCache applies only to anthropic profiles; OpenAI-compatible servers cache prompts on their own");
            }
            cache = n.get("promptCache").asBoolean();
        }
        String ttl = ModelProfile.TTL_5M;
        if (n.has("promptCacheTtl")) {
            JsonNode v = n.get("promptCacheTtl");
            if (!ModelProfile.ANTHROPIC.equals(provider)) {
                throw new ConfigException(
                        where
                                + ".promptCacheTtl applies only to anthropic profiles; OpenAI-compatible servers cache prompts on their own");
            }
            if (!v.isTextual()
                    || !v.asText().equals(ModelProfile.TTL_5M) && !v.asText().equals(ModelProfile.TTL_1H)) {
                throw new ConfigException(where + ".promptCacheTtl=" + v.asText() + ": expected \"5m\" or \"1h\"");
            }
            ttl = v.asText();
        }
        ModelPrice price = n.has("price")
                ? price(n.get("price"), where + ".price", provider, model, n.has("contextWindow") ? window : 0)
                : null;
        double compactAt = 0;
        if (n.has("compactAt")) {
            JsonNode v = n.get("compactAt");
            if (!v.isNumber()
                    || v.asDouble() < AgentSettings.MIN_COMPACT_AT
                    || v.asDouble() > AgentSettings.MAX_COMPACT_AT) {
                throw new ConfigException(
                        where + ".compactAt=" + v.asText() + ": expected a share of the context window from "
                                + AgentSettings.MIN_COMPACT_AT + " to " + AgentSettings.MAX_COMPACT_AT);
            }
            compactAt = v.asDouble();
        }
        boolean belowTier = true;
        if (n.has("compactBelowTier")) {
            if (!n.get("compactBelowTier").isBoolean()) {
                throw new ConfigException(where + ".compactBelowTier: expected true or false");
            }
            belowTier = n.get("compactBelowTier").asBoolean();
        }
        boolean bodies = false;
        if (n.has("logBodies")) {
            if (!n.get("logBodies").isBoolean()) {
                throw new ConfigException(where + ".logBodies: expected true or false");
            }
            bodies = n.get("logBodies").asBoolean();
        }
        return new ModelProfile(
                name,
                provider,
                baseUrl.replaceAll("/+$", ""),
                model,
                apiKeyEnv,
                maxTokens,
                notes,
                retries,
                retryMaxWait,
                responseTimeout,
                window,
                cache,
                price,
                summary,
                n.has("contextWindow"),
                compactAt,
                belowTier,
                ttl,
                bodies);
    }

    private static final Set<String> PRICE_KEYS =
            Set.of("input", "output", "cacheRead", "cacheWrite", "cacheWrite1h", "tiers");
    private static final Set<String> TIER_KEYS =
            Set.of("above", "input", "output", "cacheRead", "cacheWrite", "cacheWrite1h");

    /**
     * {@code {"input": 3, "output": 15, "cacheRead": 0.3, "cacheWrite": 3.75}}, US dollars per million tokens (spec 049).
     * Without the cache prices, anthropic profiles use Anthropic's multipliers (spec 205, D-234: reads by the model's family,
     * {@link CacheMultipliers#read}; writes 1.25 times input for the 5-minute cache and 2 times for the 1-hour one) and
     * openai-compatible ones the input price. {@code cacheWrite} sets the 5-minute write price and {@code cacheWrite1h}
     * the 1-hour one (#332 review F1); which TTL a request's writes used comes from the reply or the profile's
     * {@code promptCacheTtl}. Spec 204 (D-233): {@code tiers} lists up to four higher prices, each from
     * {@code above} input tokens, strictly rising and below the profile's {@code contextWindow} when it sets one.
     *
     * @param model the profile's model id, for the cache-read multiplier
     * @param window the profile's set {@code contextWindow}, or 0 when it sets none (the window is then found at start)
     */
    static ModelPrice price(JsonNode p, String where, String provider, String model, int window)
            throws ConfigException {
        if (!p.isObject()) {
            throw new ConfigException(where
                    + ": expected an object such as {\"input\": 3, \"output\": 15}, in US dollars per million tokens");
        }
        for (Map.Entry<String, JsonNode> kv : p.properties()) {
            if (!PRICE_KEYS.contains(kv.getKey())) {
                throw new ConfigException(where + "." + kv.getKey()
                        + " is not a known price (known: input, output, cacheRead, cacheWrite, cacheWrite1h, tiers)");
            }
        }
        double input = dollars(p, "input", where, null);
        double output = dollars(p, "output", where, null);
        boolean anthropic = ModelProfile.ANTHROPIC.equals(provider);
        double readX = anthropic ? CacheMultipliers.read(model) : 1;
        double read = dollars(p, "cacheRead", where, input * readX);
        double write = dollars(p, "cacheWrite", where, anthropic ? input * CacheMultipliers.WRITE_5M : input);
        double write1h = dollars(p, "cacheWrite1h", where, anthropic ? input * CacheMultipliers.WRITE_1H : input);
        List<PriceTier> tiers =
                p.has("tiers") ? tiers(p.get("tiers"), where + ".tiers", anthropic, readX, window) : List.of();
        return new ModelPrice(input, output, read, write, tiers, write1h);
    }

    /** Spec 204: {@code [{"above": 100000, "input": 0.5, "output": 2.5}]}; the cache prices default as the base price's do. */
    private static List<PriceTier> tiers(JsonNode t, String where, boolean anthropic, double readX, int window)
            throws ConfigException {
        if (!t.isArray() || t.isEmpty()) {
            throw new ConfigException(where
                    + ": expected a list of tiers such as [{\"above\": 100000, \"input\": 0.5, \"output\": 2.5}]");
        }
        if (t.size() > PriceTier.MAX_TIERS) {
            throw new ConfigException(where + ": at most " + PriceTier.MAX_TIERS + " tiers");
        }
        List<PriceTier> out = new ArrayList<>();
        long last = 0;
        for (int i = 0; i < t.size(); i++) {
            JsonNode x = t.get(i);
            String at = where + "[" + i + "]";
            if (!x.isObject()) {
                throw new ConfigException(
                        at + ": expected an object such as {\"above\": 100000, \"input\": 0.5, \"output\": 2.5}");
            }
            for (Map.Entry<String, JsonNode> kv : x.properties()) {
                if (!TIER_KEYS.contains(kv.getKey())) {
                    throw new ConfigException(
                            at + "." + kv.getKey()
                                    + " is not a known tier setting (known: above, input, output, cacheRead, cacheWrite, cacheWrite1h)");
                }
            }
            JsonNode a = x.get("above");
            if (a == null) {
                throw new ConfigException(at + ".above is required (input tokens past which the tier's prices apply)");
            }
            if (!a.isIntegralNumber() || a.asLong() < 1 || a.asLong() >= ModelProfile.MAX_CONTEXT_WINDOW) {
                throw new ConfigException(at + ".above: expected a whole number of input tokens from 1 to "
                        + (ModelProfile.MAX_CONTEXT_WINDOW - 1));
            }
            long above = a.asLong();
            if (above <= last) {
                throw new ConfigException(
                        at + ".above (" + above + ") must be above the previous tier's (" + last + ")");
            }
            if (window > 0 && above >= window) {
                throw new ConfigException(at + ".above (" + above + ") must be below contextWindow (" + window + ")");
            }
            last = above;
            double in = dollars(x, "input", at, null);
            double outp = dollars(x, "output", at, null);
            double read = dollars(x, "cacheRead", at, in * readX);
            double write = dollars(x, "cacheWrite", at, anthropic ? in * CacheMultipliers.WRITE_5M : in);
            double write1h = dollars(x, "cacheWrite1h", at, anthropic ? in * CacheMultipliers.WRITE_1H : in);
            out.add(new PriceTier(above, in, outp, read, write, write1h));
        }
        return List.copyOf(out);
    }

    private static double dollars(JsonNode p, String key, String where, Double dflt) throws ConfigException {
        JsonNode v = p.get(key);
        if (v == null) {
            if (dflt == null) {
                throw new ConfigException(where + "." + key + " is required (US dollars per million tokens)");
            }
            return dflt;
        }
        if (!v.isNumber() || v.asDouble() < 0 || v.asDouble() > ModelPrice.MAX || Double.isNaN(v.asDouble())) {
            throw new ConfigException(
                    where + "." + key + ": expected US dollars per million tokens, from 0 to " + (int) ModelPrice.MAX);
        }
        return v.asDouble();
    }

    private static java.time.Duration duration(
            JsonNode n,
            String key,
            String where,
            java.time.Duration dflt,
            java.time.Duration min,
            java.time.Duration max,
            String minText,
            String maxText)
            throws ConfigException {
        if (!n.has(key)) {
            return dflt;
        }
        String c = n.get(key).isTextual() ? Units.duration(n.get(key).asText()) : null;
        java.time.Duration d = c == null ? null : Units.parseDuration(c);
        if (d == null || d.compareTo(min) < 0 || d.compareTo(max) > 0) {
            throw new ConfigException(where + "." + key + "=" + n.get(key).asText() + ": expected a duration from "
                    + minText + " to " + maxText + ", such as 30s or 2m");
        }
        return d;
    }

    private static String text(JsonNode n, String key, String where, boolean required) throws ConfigException {
        JsonNode v = n.get(key);
        if (v == null) {
            if (required) {
                throw new ConfigException(where + "." + key + " is required");
            }
            return null;
        }
        if (!v.isTextual() || v.asText().isBlank()) {
            throw new ConfigException(where + "." + key + " must be a non-empty string");
        }
        return v.asText();
    }
}
