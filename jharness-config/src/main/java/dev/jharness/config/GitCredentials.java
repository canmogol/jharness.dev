package dev.jharness.config;

import java.net.URI;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Pattern;

/**
 * Spec 134 (D-169): the keys of {@code git.credentials} and how a remote's URL picks one. A key is {@code HOST},
 * {@code HOST/OWNER} or {@code HOST/OWNER/REPO}; the most specific key that matches the URL wins. Matching is exact per
 * path segment: the host and owner ignore case, the repository doesn't, and {@code .git} is stripped from the URL. A URL
 * whose path is encoded ({@code %}) or isn't plain names matches host keys only.
 */
public final class GitCredentials {

    /** A host name, with an optional port. */
    static final Pattern HOST =
            Pattern.compile("[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?(\\.[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?)*(:[0-9]{1,5})?");
    /** An owner or repository name, as GitHub allows them. */
    static final Pattern NAME = Pattern.compile("[A-Za-z0-9_.-]{1,100}");

    static final String EXPECTED =
            "expected a host name such as github.com, HOST/OWNER such as github.com/acme, or HOST/OWNER/REPO such as"
                    + " github.com/acme/menu.stream";

    private GitCredentials() {}

    /** One key of {@code git.credentials}: the host (lower case, with a port if any), then the owner (lower case) and repository, or null. */
    public record Key(String host, String owner, String repo) {

        /**
         * Parses and checks a key.
         *
         * @throws IllegalArgumentException with what is wrong and what is expected
         */
        public static Key parse(String raw) {
            if (raw == null || raw.isEmpty()) {
                throw new IllegalArgumentException("the key is empty; " + EXPECTED);
            }
            if (raw.contains("://")) {
                throw new IllegalArgumentException("leave out the scheme (https://); " + EXPECTED);
            }
            if (raw.indexOf('@') >= 0) {
                throw new IllegalArgumentException("leave out the user name; " + EXPECTED);
            }
            if (raw.endsWith("/")) {
                throw new IllegalArgumentException("leave out the trailing /; " + EXPECTED);
            }
            String[] parts = raw.split("/", -1);
            if (parts.length > 3) {
                throw new IllegalArgumentException("at most three parts, HOST/OWNER/REPO; " + EXPECTED);
            }
            String host = parts[0].toLowerCase(Locale.ROOT);
            if (!HOST.matcher(host).matches()) {
                throw new IllegalArgumentException("\"" + parts[0] + "\" isn't a host name; " + EXPECTED);
            }
            // Spec 173: a Bitbucket Data Center personal project, ~USER, is an owner; '~' only leads one.
            String owner = parts.length > 1
                    ? parts[1].startsWith("~") ? "~" + name(parts[1].substring(1), "owner") : name(parts[1], "owner")
                    : null;
            String repo = parts.length > 2 ? name(parts[2], "repository") : null;
            if (repo != null && repo.toLowerCase(Locale.ROOT).endsWith(".git")) {
                throw new IllegalArgumentException("leave out .git at the end; " + EXPECTED);
            }
            return new Key(host, owner == null ? null : owner.toLowerCase(Locale.ROOT), repo);
        }

        private static String name(String s, String what) {
            if (!NAME.matcher(s).matches() || s.equals(".") || s.equals("..")) {
                throw new IllegalArgumentException("\"" + s + "\" isn't a valid " + what
                        + " name (letters, digits, '.', '-' and '_'); " + EXPECTED);
            }
            return s;
        }

        /** How specific the key is: 1 for a host, 2 for an owner, 3 for a repository. */
        public int rank() {
            return repo != null ? 3 : owner != null ? 2 : 1;
        }

        /** Whether this key covers the target. */
        public boolean matches(Target t) {
            if (!host.equals(t.host())) {
                return false;
            }
            if (owner == null) {
                return true;
            }
            if (t.owner() == null || !owner.equalsIgnoreCase(t.owner())) {
                return false;
            }
            return repo == null || repo.equals(t.repo());
        }

        /** The key as written in settings, in its canonical form. */
        public String text() {
            return host + (owner == null ? "" : "/" + owner + (repo == null ? "" : "/" + repo));
        }

        @Override
        public String toString() {
            return text();
        }
    }

    /**
     * Where a git or GitHub request goes: the host (lower case, with a port unless it is 443), the owner when the path has
     * at least two plain segments, and the repository when it has exactly two.
     */
    public record Target(String host, String owner, String repo) {

        /**
         * The target of an {@code https://} URL.
         *
         * @throws IllegalArgumentException when the URL isn't https, has no host, or has a user name or password in it
         */
        public static Target of(URI url) {
            if (url == null || !"https".equalsIgnoreCase(url.getScheme()) || url.getHost() == null) {
                throw new IllegalArgumentException("not an https:// URL with a host");
            }
            if (url.getRawUserInfo() != null) {
                throw new IllegalArgumentException("the URL has a user name or password in it");
            }
            String host = url.getHost().toLowerCase(Locale.ROOT)
                    + (url.getPort() == -1 || url.getPort() == 443 ? "" : ":" + url.getPort());
            String path = url.getRawPath() == null ? "" : url.getRawPath();
            if (path.indexOf('%') >= 0) {
                return new Target(host, null, null);
            }
            path = path.replaceAll("/+$", "");
            if (path.endsWith(".git")) {
                path = path.substring(0, path.length() - 4);
            }
            if (!path.startsWith("/")) {
                return new Target(host, null, null);
            }
            String[] seg = path.substring(1).split("/", -1);
            for (String s : seg) {
                if (!NAME.matcher(s).matches() || s.equals(".") || s.equals("..")) {
                    return new Target(host, null, null);
                }
            }
            if (seg.length < 2) {
                return new Target(host, null, null);
            }
            return new Target(host, seg[0], seg.length == 2 ? seg[1] : null);
        }

        /** The keys that would cover this target, most specific first, for the message that says how to map a token. */
        public List<String> keys() {
            List<String> k = new ArrayList<>();
            if (repo != null) {
                k.add(host + "/" + owner + "/" + repo);
            }
            if (owner != null) {
                k.add(host + "/" + owner);
            }
            k.add(host);
            return k;
        }

        /** {@code HOST/OWNER/REPO}, or as much of it as is known. */
        public String text() {
            return keys().getFirst();
        }
    }

    /** The most specific key in {@code byKey} that covers the target, with its value; null when none does. */
    public static <V> Map.Entry<Key, V> best(Map<Key, V> byKey, Target t) {
        Map.Entry<Key, V> best = null;
        for (Map.Entry<Key, V> e : byKey.entrySet()) {
            if (e.getKey().matches(t)
                    && (best == null || e.getKey().rank() > best.getKey().rank())) {
                best = e;
            }
        }
        return best;
    }
}
