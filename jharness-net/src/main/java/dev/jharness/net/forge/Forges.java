package dev.jharness.net.forge;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;

/**
 * Spec 172 (D-208): which adapter serves a remote. Built-in hosts ({@code github.com}, {@code gitlab.com},
 * {@code codeberg.org}) need no setting; a self-hosted one is named in the user's {@code git.hosts}, host to kind, as a
 * project's settings never set {@code git} (D-055). Adding a product is a new {@link Forge} in {@link #ADAPTERS}.
 */
public final class Forges {

    /** Every adapter, by kind. */
    public static final List<Forge> ADAPTERS = List.of(GitHubForge.INSTANCE, GitLabForge.INSTANCE, GiteaForge.GITEA, GiteaForge.FORGEJO);

    private final Map<String, Forge> byHost;

    private Forges(Map<String, Forge> byHost) {
        this.byHost = Map.copyOf(byHost);
    }

    /** The built-in hosts only. */
    public static Forges builtIn() {
        return of(Map.of());
    }

    /**
     * The built-in hosts and the user's {@code git.hosts}.
     *
     * @param hosts host (lower case, with a port if not 443) to kind, as {@code GitSettings} checked them
     * @throws IllegalArgumentException for an unknown kind, or a built-in host named as another kind
     */
    public static Forges of(Map<String, String> hosts) {
        Map<String, Forge> m = new LinkedHashMap<>();
        for (Forge f : ADAPTERS) {
            f.builtInHosts().forEach(h -> m.put(h, f));
        }
        for (Map.Entry<String, String> e : new TreeMap<>(hosts).entrySet()) {
            Forge f = kind(e.getValue());
            Forge before = m.get(e.getKey());
            if (before != null && !before.kind().equals(f.kind()) && before.builtInHosts().contains(e.getKey())) {
                throw new IllegalArgumentException("git.hosts." + e.getKey() + ": " + e.getKey() + " is " + before.kind()
                        + " already; leave it out");
            }
            m.put(e.getKey(), f);
        }
        return new Forges(m);
    }

    /** The adapter of a kind. */
    public static Forge kind(String kind) {
        return ADAPTERS.stream().filter(f -> f.kind().equals(kind)).findFirst()
                .orElseThrow(() -> new IllegalArgumentException("no git host kind " + kind + " (known: "
                        + String.join(", ", ADAPTERS.stream().map(Forge::kind).toList()) + ")"));
    }

    /** The adapter for a host ({@link GitRemote#webHost()}), or null. */
    public Forge forHost(String host) {
        return byHost.get(host);
    }

    /** A remote's adapter and repository. */
    public record Found(Forge forge, ForgeRepo repo) {}

    /**
     * Finds the adapter for a remote and the repository it names.
     *
     * @throws IllegalArgumentException saying which remotes work and how to name a self-hosted host
     */
    public Found find(GitRemote remote) {
        Forge f = byHost.get(remote.webHost());
        if (f == null) {
            throw new IllegalArgumentException("pull requests need a https://github.com/OWNER/REPO remote, one on gitlab.com or codeberg.org,"
                    + " or one on a host the user names in ~/.jharness/settings.json: \"git\": {\"hosts\": {\"" + remote.webHost()
                    + "\": \"KIND\"}} with KIND one of " + String.join(", ", ADAPTERS.stream().map(Forge::kind).toList())
                    + " (GitHub Enterprise Server is github), then restarts JHarness");
        }
        return new Found(f, f.repository(remote));
    }
}
