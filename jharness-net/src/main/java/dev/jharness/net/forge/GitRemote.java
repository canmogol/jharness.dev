package dev.jharness.net.forge;

import java.net.URI;
import java.net.URISyntaxException;
import java.util.List;
import java.util.Locale;
import java.util.regex.Pattern;

/**
 * Spec 172: a git remote's URL, as {@code git remote get-url} gives it, taken apart for finding the repository on its
 * host. Three shapes: {@code https://HOST[:PORT]/PATH}, {@code ssh://[USER@]HOST[:PORT]/PATH} and git's scp-like
 * {@code [USER@]HOST:PATH}. Only pull requests read ssh and scp-like remotes; git itself still runs over https only.
 *
 * @param scheme {@code https} or {@code ssh} (scp-like remotes are ssh)
 * @param host the host in lower case, without a port
 * @param port the URL's port, or -1; for ssh it is the ssh port, which says nothing about the web server
 * @param path the path's segments, without empty ones and without {@code .git} at the end
 */
public record GitRemote(String scheme, String host, int port, List<String> path) {

    static final int MAX = 2048;
    /** One DNS label; the host is checked label by label, so the pattern never backtracks across dots. */
    private static final Pattern LABEL = Pattern.compile("[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?");

    private static final Pattern USER = Pattern.compile("[A-Za-z0-9._-]{1,100}");
    private static final Pattern SEGMENT = Pattern.compile("[A-Za-z0-9_.~+-]{1,255}");

    public GitRemote {
        path = List.copyOf(path);
    }

    /**
     * Parses a remote URL.
     *
     * @throws IllegalArgumentException saying what is wrong; it never repeats a password from the URL
     */
    public static GitRemote parse(String raw) {
        if (raw == null || raw.isBlank()) {
            throw new IllegalArgumentException("the remote has no URL");
        }
        String s = raw.strip();
        if (s.length() > MAX || s.chars().anyMatch(c -> c < 0x21 || c == 0x7f)) {
            throw new IllegalArgumentException(
                    "the remote's URL is over " + MAX + " characters or has spaces or control characters in it");
        }
        int scheme = s.indexOf("://");
        if (scheme >= 0) {
            return url(s, s.substring(0, scheme).toLowerCase(Locale.ROOT));
        }
        int colon = s.indexOf(':');
        int slash = s.indexOf('/');
        if (colon > 0 && (slash < 0 || colon < slash)) {
            // git's scp-like form: [user@]host:path, a ':' before any '/'.
            String authority = s.substring(0, colon);
            int at = authority.lastIndexOf('@');
            if (at >= 0 && !USER.matcher(authority.substring(0, at)).matches()) {
                throw new IllegalArgumentException(
                        "the remote's user name isn't plain (letters, digits, '.', '-' and '_')");
            }
            return new GitRemote("ssh", host(authority.substring(at + 1)), -1, segments(s.substring(colon + 1)));
        }
        throw new IllegalArgumentException(
                "the remote isn't an https://, ssh:// or USER@HOST:PATH URL (a local path has no host)");
    }

    private static GitRemote url(String s, String scheme) {
        if (!scheme.equals("https") && !scheme.equals("ssh")) {
            throw new IllegalArgumentException(
                    "the remote's scheme is " + (scheme.length() > 20 ? scheme.substring(0, 20) + "…" : scheme)
                            + ":; pull requests need an https://, ssh:// or USER@HOST:PATH remote");
        }
        URI u;
        try {
            u = new URI(s);
        } catch (URISyntaxException e) {
            throw new IllegalArgumentException(
                    "the remote's URL isn't valid: " + e.getReason().replaceAll("@.*", "@…"));
        }
        if (u.getRawQuery() != null || u.getRawFragment() != null) {
            throw new IllegalArgumentException("the remote's URL has a query or fragment");
        }
        String user = u.getRawUserInfo();
        if (user != null && (scheme.equals("https") || !USER.matcher(user).matches())) {
            throw new IllegalArgumentException(
                    "the remote's URL has a user name or password in it; JHarness sends only tokens mapped in git.credentials");
        }
        if (u.getHost() == null) {
            throw new IllegalArgumentException("the remote's URL has no host");
        }
        return new GitRemote(
                scheme, host(u.getHost()), u.getPort(), segments(u.getRawPath() == null ? "" : u.getRawPath()));
    }

    private static String host(String h) {
        String host = h.toLowerCase(Locale.ROOT);
        if (!validHost(host)) {
            throw new IllegalArgumentException("the remote's host isn't a host name");
        }
        return host;
    }

    private static List<String> segments(String raw) {
        String p = raw.replaceAll("/+$", "");
        if (p.endsWith(".git")) {
            p = p.substring(0, p.length() - 4);
        }
        p = p.replaceAll("^/+", "");
        if (p.isEmpty()) {
            throw new IllegalArgumentException("the remote's URL has no repository path");
        }
        List<String> seg = List.of(p.split("/", -1));
        for (String x : seg) {
            if (!SEGMENT.matcher(x).matches() || x.equals(".") || x.equals("..")) {
                throw new IllegalArgumentException(
                        "the remote's path has a part that isn't a plain name (letters, digits, '.', '-', '_')");
            }
        }
        return seg;
    }

    /**
     * The host a token and a {@code git.hosts} entry are keyed by: the host, with the port for an https remote on another
     * port than 443. An ssh remote's port is the ssh server's, so it is left out.
     */
    public String webHost() {
        return scheme.equals("https") && port != -1 && port != 443 ? host + ":" + port : host;
    }

    /** The URL to show: never had a password in it (those are refused). */
    @Override
    public String toString() {
        return scheme + "://" + host + (port == -1 ? "" : ":" + port) + "/" + String.join("/", path);
    }

    private static boolean validHost(String host) {
        if (host.isEmpty() || host.length() > MAX) {
            return false;
        }
        for (String label : host.split("\\.", -1)) {
            if (!LABEL.matcher(label).matches()) {
                return false;
            }
        }
        return true;
    }
}
