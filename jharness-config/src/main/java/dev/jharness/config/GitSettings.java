package dev.jharness.config;

import com.fasterxml.jackson.databind.JsonNode;
import java.util.Map;
import java.util.TreeMap;
import java.util.regex.Pattern;

/**
 * The {@code git} section (spec 017, D-055): {@code credentials} maps a key to the name of a secret (D-042) whose token git
 * sends for that key only. Spec 134 (D-169): a key is {@code HOST}, {@code HOST/OWNER} or {@code HOST/OWNER/REPO}, kept in
 * its canonical form (host and owner in lower case). Spec 172 (D-208): {@code hosts} names a self-hosted git host's kind,
 * such as {@code "git.acme.corp": "gitlab"}, so pull requests can be opened there (spec 173: Bitbucket Data Center too). Only the user's settings may set either.
 */
public record GitSettings(Map<String, String> credentials, Map<String, String> hosts) {

    private static final Pattern SECRET = Pattern.compile("[A-Za-z_][A-Za-z0-9_]{0,127}");
    /**
     * Spec 172: the kinds a {@code git.hosts} entry may name; each has a pull request adapter. Spec 173: {@code bitbucket}
     * (Cloud, bitbucket.org only) and {@code bitbucket-datacenter}.
     */
    public static final java.util.List<String> KINDS =
            java.util.List.of("github", "gitlab", "gitea", "forgejo", "bitbucket", "bitbucket-datacenter");

    public GitSettings {
        credentials = Map.copyOf(credentials);
        hosts = Map.copyOf(hosts);
    }

    public GitSettings(Map<String, String> credentials) {
        this(credentials, Map.of());
    }

    public static GitSettings defaults() {
        return new GitSettings(Map.of(), Map.of());
    }

    static GitSettings parse(JsonNode section, String source) throws ConfigException {
        if (section == null) {
            return defaults();
        }
        if (!section.isObject()) {
            throw new ConfigException(source + ": \"git\" must be an object");
        }
        Map<String, String> creds = new TreeMap<>();
        Map<String, String> hosts = new TreeMap<>();
        Map<String, String> written = new TreeMap<>();
        for (Map.Entry<String, JsonNode> e : section.properties()) {
            String where = source + ": git." + e.getKey();
            if (e.getKey().equals("hosts")) {
                hosts(e.getValue(), where, hosts);
                continue;
            }
            if (!e.getKey().equals("credentials")) {
                throw new ConfigException(where + " is not a known setting (known: credentials, hosts)");
            }
            if (!e.getValue().isObject()) {
                throw new ConfigException(
                        where + " must be an object of HOST, HOST/OWNER or HOST/OWNER/REPO to secret name");
            }
            for (Map.Entry<String, JsonNode> c : e.getValue().properties()) {
                GitCredentials.Key key;
                try {
                    key = GitCredentials.Key.parse(c.getKey());
                } catch (IllegalArgumentException bad) {
                    throw new ConfigException(where + "." + c.getKey() + ": " + bad.getMessage());
                }
                if (!c.getValue().isTextual()
                        || !SECRET.matcher(c.getValue().asText()).matches()) {
                    throw new ConfigException(
                            where + "." + c.getKey() + ": expected the name of a secret, such as GITHUB_TOKEN");
                }
                String before = written.put(key.text(), c.getKey());
                if (before != null) {
                    throw new ConfigException(where + ": \"" + before + "\" and \"" + c.getKey()
                            + "\" are the same key (the host and owner" + " ignore case); keep one");
                }
                creds.put(key.text(), c.getValue().asText());
            }
        }
        return new GitSettings(creds, hosts);
    }

    /** Spec 172: {@code HOST} (with a port if the web server isn't on 443) to one of {@link #KINDS}. */
    private static void hosts(JsonNode section, String where, Map<String, String> into) throws ConfigException {
        if (!section.isObject()) {
            throw new ConfigException(where + " must be an object of host name to kind (" + String.join(", ", KINDS)
                    + "), such as" + " {\"git.acme.corp\": \"gitlab\"}");
        }
        for (Map.Entry<String, JsonNode> h : section.properties()) {
            String host = h.getKey().toLowerCase(java.util.Locale.ROOT);
            if (!GitCredentials.HOST.matcher(host).matches()) {
                throw new ConfigException(where + "." + h.getKey()
                        + ": expected a host name such as git.acme.corp (no scheme, user or path)");
            }
            if (!h.getValue().isTextual() || !KINDS.contains(h.getValue().asText())) {
                throw new ConfigException(where + "." + h.getKey() + ": expected one of " + String.join(", ", KINDS));
            }
            if (into.put(host, h.getValue().asText()) != null) {
                throw new ConfigException(
                        where + ": \"" + h.getKey() + "\" is named twice (host names ignore case); keep one");
            }
        }
    }
}
