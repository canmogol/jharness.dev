package dev.jharness.security;

import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/**
 * Spec 216 (D-250): the credential files and folders other tools keep in the home, hidden from every child (D-048, D-213)
 * and, since spec 216, from the agent's path calls and git output wherever the workspace or a mount reaches them (the home
 * as the workspace, a folder above it, a mounted home). Moved here from {@code ChildSandbox} so the file policy reads the
 * same list.
 */
public final class HiddenHome {

    private HiddenHome() {}

    /** The user's keychain files, which no tool definition gives back either (D-220). */
    public static final String KEYCHAINS = "Library/Keychains";

    /**
     * What every child can't read under the home, relative to it: D-048's credential folders, and since spec 177 (D-213,
     * F-06) the credential files and folders other tools keep there. A user's own tool definition may give one back
     * read-only ({@code ChildSandbox.Reads}), never {@code .jharness} or {@link #KEYCHAINS}.
     */
    public static final List<String> PATHS = List.of(
            ".jharness",
            ".ssh",
            ".aws",
            ".gnupg",
            ".config/gcloud",
            ".netrc",
            ".git-credentials",
            ".config/gh",
            ".config/hub",
            ".config/glab-cli",
            ".docker/config.json",
            ".kube/config",
            ".npmrc",
            ".yarnrc.yml",
            ".m2/settings.xml",
            ".m2/settings-security.xml",
            ".gradle/gradle.properties",
            ".cargo/credentials",
            ".cargo/credentials.toml",
            ".pypirc",
            ".gem/credentials",
            ".terraform.d/credentials.tfrc.json",
            ".azure",
            ".config/op",
            ".vault-token",
            ".pgpass",
            ".my.cnf",
            ".s3cfg",
            ".boto",
            ".oci",
            ".composer/auth.json",
            ".config/composer/auth.json",
            ".huggingface/token",
            ".cache/huggingface/token",
            // Spec 186 (review R5 of PR #303): the XDG places of files above, and MySQL's login paths.
            ".config/git/credentials",
            ".local/share/gem/credentials",
            ".config/containers/auth.json",
            ".config/pnpm/rc",
            ".mylogin.cnf",
            // Spec 186 (review B4 of PR #303): pip (shipped) and Poetry index credentials, Bundler's, Terraform's CLI
            // config,
            // NuGet's and Helm's registry logins.
            ".config/pip/pip.conf",
            ".pip/pip.conf",
            ".config/pypoetry/auth.toml",
            ".bundle/config",
            ".terraformrc",
            ".nuget/NuGet/NuGet.Config",
            ".config/helm/registry/config.json",
            // Spec 186 (review C1 of PR #303): where pip, Poetry, Helm, pnpm and glab keep the same files on macOS.
            "Library/Application Support/pip/pip.conf",
            "Library/Application Support/pypoetry/auth.toml",
            "Library/Preferences/helm/registry/config.json",
            "Library/Preferences/pnpm/rc",
            "Library/Application Support/glab-cli",
            // Spec 228: macOS's keychain files, and where Apple's upload tools look for App Store Connect API keys:
            // private keys in plain text (*.p8), which no deny glob matches.
            KEYCHAINS,
            ".appstoreconnect",
            ".private_keys",
            "private_keys");

    /**
     * Spec 186 (reviews B3 and C2 of PR #303): where the host's environment moves files and folders of {@link #PATHS}.
     * Exactly these variables are read: {@code XDG_CONFIG_HOME}, {@code XDG_DATA_HOME} and {@code XDG_CACHE_HOME} (the
     * list's {@code .config/}, {@code .local/share/} and {@code .cache/} entries under them); the folders {@code GH_CONFIG_DIR},
     * {@code GNUPGHOME}, {@code CLOUDSDK_CONFIG} and {@code AZURE_CONFIG_DIR}; {@code config.json} in {@code DOCKER_CONFIG},
     * {@code credentials} and {@code credentials.toml} in {@code CARGO_HOME}, {@code gradle.properties} in
     * {@code GRADLE_USER_HOME}, {@code token} in {@code HF_HOME}; the files {@code AWS_SHARED_CREDENTIALS_FILE},
     * {@code AWS_CONFIG_FILE}, {@code NETRC}, {@code NPM_CONFIG_USERCONFIG} (either case), {@code PGPASSFILE},
     * {@code HF_TOKEN_PATH}, {@code PIP_CONFIG_FILE}, {@code TF_CLI_CONFIG_FILE}, {@code HELM_REGISTRY_CONFIG}; and every
     * file {@code KUBECONFIG} lists. Hidden besides the default places. A relative or empty value is ignored, as the tools
     * treat it as unset or relative to a folder they would change to.
     */
    public static List<Path> envHidden(Map<String, String> env) {
        List<Path> out = new ArrayList<>();
        for (String[] xdg : new String[][] {
            {"XDG_CONFIG_HOME", ".config/"}, {"XDG_DATA_HOME", ".local/share/"}, {"XDG_CACHE_HOME", ".cache/"}
        }) {
            Path base = absolute(env.get(xdg[0]));
            if (base != null) {
                for (String h : PATHS) {
                    if (h.startsWith(xdg[1])) {
                        out.add(base.resolve(h.substring(xdg[1].length())));
                    }
                }
            }
        }
        for (String v : List.of(
                "GH_CONFIG_DIR",
                "GNUPGHOME",
                "CLOUDSDK_CONFIG",
                "AZURE_CONFIG_DIR",
                "AWS_SHARED_CREDENTIALS_FILE",
                "AWS_CONFIG_FILE",
                "NETRC",
                "NPM_CONFIG_USERCONFIG",
                "npm_config_userconfig",
                "PGPASSFILE",
                "HF_TOKEN_PATH",
                "PIP_CONFIG_FILE",
                "TF_CLI_CONFIG_FILE",
                "HELM_REGISTRY_CONFIG")) {
            Path p = absolute(env.get(v));
            if (p != null) {
                out.add(p);
            }
        }
        for (String[] in : new String[][] {
            {"DOCKER_CONFIG", "config.json"},
            {"CARGO_HOME", "credentials"},
            {"CARGO_HOME", "credentials.toml"},
            {"GRADLE_USER_HOME", "gradle.properties"},
            {"HF_HOME", "token"}
        }) {
            Path base = absolute(env.get(in[0]));
            if (base != null) {
                out.add(base.resolve(in[1]));
            }
        }
        String kube = env.get("KUBECONFIG");
        if (kube != null) {
            for (String k : kube.split(java.io.File.pathSeparator)) {
                Path f = absolute(k);
                if (f != null) {
                    out.add(f);
                }
            }
        }
        return out.stream().distinct().toList();
    }

    private static Path absolute(String value) {
        if (value == null || value.isBlank()) {
            return null;
        }
        try {
            Path p = Path.of(value);
            return p.isAbsolute() ? p.normalize() : null;
        } catch (java.nio.file.InvalidPathException e) {
            return null;
        }
    }

    /** Spec 186: {@link #envHidden} of this host, read once when JHarness starts. */
    public static final List<Path> HOST_ENV = envHidden(dev.jharness.config.Environment.all());
}
