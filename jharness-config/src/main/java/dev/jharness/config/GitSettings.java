package dev.jharness.config;

import java.util.Map;
import java.util.TreeMap;
import java.util.regex.Pattern;

import com.fasterxml.jackson.databind.JsonNode;

/**
 * The {@code git} section (spec 017, D-055): {@code credentials} maps a key to the name of a secret (D-042) whose token git
 * sends for that key only. Spec 134 (D-169): a key is {@code HOST}, {@code HOST/OWNER} or {@code HOST/OWNER/REPO}, kept in
 * its canonical form (host and owner in lower case). Only the user's settings may set it.
 */
public record GitSettings(Map<String, String> credentials) {

    private static final Pattern SECRET = Pattern.compile("[A-Za-z_][A-Za-z0-9_]{0,127}");

    public GitSettings {
        credentials = Map.copyOf(credentials);
    }

    public static GitSettings defaults() {
        return new GitSettings(Map.of());
    }

    static GitSettings parse(JsonNode section, String source) throws ConfigException {
        if (section == null) {
            return defaults();
        }
        if (!section.isObject()) {
            throw new ConfigException(source + ": \"git\" must be an object");
        }
        Map<String, String> creds = new TreeMap<>();
        Map<String, String> written = new TreeMap<>();
        for (Map.Entry<String, JsonNode> e : section.properties()) {
            String where = source + ": git." + e.getKey();
            if (!e.getKey().equals("credentials")) {
                throw new ConfigException(where + " is not a known setting (known: credentials)");
            }
            if (!e.getValue().isObject()) {
                throw new ConfigException(where + " must be an object of HOST, HOST/OWNER or HOST/OWNER/REPO to secret name");
            }
            for (Map.Entry<String, JsonNode> c : e.getValue().properties()) {
                GitCredentials.Key key;
                try {
                    key = GitCredentials.Key.parse(c.getKey());
                } catch (IllegalArgumentException bad) {
                    throw new ConfigException(where + "." + c.getKey() + ": " + bad.getMessage());
                }
                if (!c.getValue().isTextual() || !SECRET.matcher(c.getValue().asText()).matches()) {
                    throw new ConfigException(where + "." + c.getKey() + ": expected the name of a secret, such as GITHUB_TOKEN");
                }
                String before = written.put(key.text(), c.getKey());
                if (before != null) {
                    throw new ConfigException(where + ": \"" + before + "\" and \"" + c.getKey() + "\" are the same key (the host and owner"
                            + " ignore case); keep one");
                }
                creds.put(key.text(), c.getValue().asText());
            }
        }
        return new GitSettings(creds);
    }
}
