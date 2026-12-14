package dev.jharness.net.forge;

import java.util.List;

import dev.jharness.config.GitCredentials;

/**
 * Spec 172: a repository on a git host, as an adapter found it in a remote's URL.
 *
 * @param host the git host in lower case, with a port when its web server isn't on 443 ({@link GitRemote#webHost()}); the
 *     {@code git.credentials} key and the {@code git.hosts} entry are this host's, whatever host the API is on
 * @param path the repository's path on the host: {@code [OWNER, REPO]}, or for GitLab {@code [GROUP, SUBGROUP…, PROJECT]};
 *     for Bitbucket Data Center {@code [PROJECT, REPO]} without the {@code scm} prefix
 */
public record ForgeRepo(String host, List<String> path) {

    public ForgeRepo {
        path = List.copyOf(path);
        if (path.size() < 2) {
            throw new IllegalArgumentException("a repository path has at least two parts");
        }
    }

    /** {@code OWNER/REPO}, or {@code GROUP/SUBGROUP/PROJECT}. */
    public String fullName() {
        return String.join("/", path);
    }

    /** Everything before the last part: the owner, or the group and its subgroups. */
    public String namespace() {
        return String.join("/", path.subList(0, path.size() - 1));
    }

    /** The last part: the repository or project. */
    public String name() {
        return path.getLast();
    }

    /**
     * The {@code git.credentials} target, as spec 134 matches a URL: {@code HOST/OWNER/REPO} for a two-part path, and
     * {@code HOST/GROUP} (then {@code HOST}) for a longer one, so a subgroup's project never takes a sibling's token.
     */
    public GitCredentials.Target target() {
        return new GitCredentials.Target(host, path.getFirst(), path.size() == 2 ? path.get(1) : null);
    }
}
