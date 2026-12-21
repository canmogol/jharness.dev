package dev.jharness.process;

import dev.jharness.security.DenyList;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.attribute.PosixFilePermissions;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * The OS sandbox every child process runs in (D-048, spec 012): Seatbelt on macOS, bubblewrap on
 * Linux. Children may write only to the workspace (not its {@code .jharness/}) and a private temp
 * folder, can't read credential folders, and have no network. When the sandbox is missing or
 * doesn't work, it is unavailable and {@link ProcessRunner} runs nothing. Build tools (spec 013) get
 * {@link Grants}: their cache folders, and a network path to the egress proxy's port only (D-049).
 */
public final class ChildSandbox {

    static final Path SANDBOX_EXEC = Path.of("/usr/bin/sandbox-exec");
    static final Path BWRAP = Path.of("/usr/bin/bwrap");
    static final Path TRUE = Path.of("/usr/bin/true");
    static final Path TOUCH = Path.of("/usr/bin/touch");

    /**
     * What every child can't read under the home, relative to it: D-048's credential folders, and since spec 177 (D-213,
     * F-06) the credential files and folders other tools keep there. A user's own tool definition may give one back
     * read-only ({@link Reads}), never {@code .jharness}.
     */
    public static final List<String> HOME_HIDDEN = List.of(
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
            "Library/Application Support/glab-cli");

    /**
     * Spec 186 (reviews B3 and C2 of PR #303): where the host's environment moves files and folders of {@link #HOME_HIDDEN}.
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
    static List<Path> envHidden(Map<String, String> env) {
        List<Path> out = new ArrayList<>();
        for (String[] xdg : new String[][] {
            {"XDG_CONFIG_HOME", ".config/"}, {"XDG_DATA_HOME", ".local/share/"}, {"XDG_CACHE_HOME", ".cache/"}
        }) {
            Path base = absolute(env.get(xdg[0]));
            if (base != null) {
                for (String h : HOME_HIDDEN) {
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

    /**
     * Spec 186 (reviews C3 and C4 of PR #303): whether a path the environment names can be hidden. Not when it, with its
     * links resolved, is or holds the home or the workspace (those resolved too): hiding them would refuse every run. Not
     * when it, or what it links to, lies in what bubblewrap replaces ({@code /dev/fd/N} from {@code KUBECONFIG=<(...)}):
     * the sandbox can't make the bind target there, and the child sees its own {@code /dev} and {@code /proc} anyway. A
     * pipe or socket elsewhere stays hidden: bubblewrap binds the stand-in over it, and skipping it would leave it readable.
     */
    static boolean hideable(Path e, Path home, Path workspace) {
        if (e.getNameCount() == 0 || underReplaced(e)) {
            return false;
        }
        Path real = realOrAbsolute(e);
        if (real.getNameCount() == 0 || underReplaced(real)) {
            return false;
        }
        for (Path keep : List.of(
                home.toAbsolutePath().normalize(),
                realOrAbsolute(home),
                workspace.toAbsolutePath().normalize(),
                realOrAbsolute(workspace))) {
            if (keep.startsWith(e) || keep.startsWith(real)) {
                return false;
            }
        }
        return true;
    }

    private static boolean underReplaced(Path p) {
        Path a = p.toAbsolutePath().normalize();
        return REPLACED.stream().anyMatch(a::startsWith);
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
    static final List<Path> HOST_ENV_HIDDEN = envHidden(dev.jharness.config.Environment.all());

    /** Spec 177: a run with more deny-listed workspace files than this is refused rather than run with some of them readable. */
    static final int MAX_HIDDEN_FILES = 2000;

    /**
     * @param workspace the project folder; writable except {@code .jharness/}
     * @param tmp a private temp folder; writable, passed as {@code TMPDIR}
     * @param hidden folders and files children can't read
     * @param deny the session's deny list (spec 177, F-02): the workspace files it matches are hidden from children too
     * @param state JHarness's own folder ({@code ~/.jharness}), hidden from every child and never writable to one, where
     *     the Linux stand-in for hidden files lives (spec 186, review C5 of PR #303); null for a policy that isn't a
     *     session's, whose stand-in is made once under the host's temp folder and never made again there
     * @param readable folders and files every child may read besides the allowlist's own (spec 197, {@code processes.readable});
     *     on Linux only, where a child's root holds nothing else ({@link RootAllowlist})
     */
    public record Policy(Path workspace, Path tmp, List<Path> hidden, DenyList deny, Path state, List<Path> readable) {

        public Policy {
            hidden = List.copyOf(hidden);
            java.util.Objects.requireNonNull(deny, "deny");
            readable = List.copyOf(readable);
        }

        public Policy(Path workspace, Path tmp, List<Path> hidden, DenyList deny, Path state) {
            this(workspace, tmp, hidden, deny, state, List.of());
        }

        /** Not a session's: no state folder. */
        public Policy(Path workspace, Path tmp, List<Path> hidden, DenyList deny) {
            this(workspace, tmp, hidden, deny, null);
        }

        /** The same policy, with these folders readable too (spec 197). */
        public Policy withReadable(List<Path> r) {
            return new Policy(workspace, tmp, hidden, deny, state, r);
        }

        /** With the built-in deny list. */
        public Policy(Path workspace, Path tmp, List<Path> hidden) {
            this(workspace, tmp, hidden, new DenyList(List.of()));
        }

        /** {@link #HOME_HIDDEN} under {@code home}, and the built-in deny list. */
        public static Policy forSession(Path workspace, Path tmp, Path home) {
            return forSession(workspace, tmp, home, List.of());
        }

        /** {@link #HOME_HIDDEN} under {@code home}, and the deny list with the session's {@code files.deny} globs. */
        public static Policy forSession(Path workspace, Path tmp, Path home, List<String> deny) {
            return forSession(workspace, tmp, home, deny, null);
        }

        /**
         * Spec 186 (review B3 of PR #303): also where {@code env} moves those files ({@link ChildSandbox#envHidden}); null
         * is this host's environment, as JHarness read it at start.
         */
        static Policy forSession(Path workspace, Path tmp, Path home, List<String> deny, Map<String, String> env) {
            List<Path> hidden =
                    new ArrayList<>(HOME_HIDDEN.stream().map(home::resolve).toList());
            // Spec 212 (D-248): the real user's JHarness folder too, when the session has another home (the test option
            // --home).
            Path user = userHome();
            if (user != null
                    && !hidden.contains(user.resolve(".jharness"))
                    && hideable(user.resolve(".jharness"), home, workspace)) {
                hidden.add(user.resolve(".jharness"));
            }
            for (Path e : env == null ? HOST_ENV_HIDDEN : envHidden(env)) {
                if (!hidden.contains(e) && hideable(e, home, workspace)) {
                    hidden.add(e);
                }
            }
            // Spec 186 (review C5 of PR #303): the stand-in for hidden files lives in JHarness's own folder.
            return new Policy(workspace, tmp, List.copyOf(hidden), new DenyList(deny), home.resolve(".jharness"));
        }
    }

    /**
     * Review A1 of PR #308 (D-227): the values of a run that a trusted project's tool file or the model chose, not the host or
     * the user. They bring no folder into a Linux child's root ({@link RootAllowlist}); one inside the workspace, a grant or a
     * folder already there is seen anyway.
     *
     * @param args argv entries, as passed
     * @param env names of environment variables
     */
    public record Confined(List<String> args, List<String> env) {

        public static final Confined NONE = new Confined(List.of(), List.of());

        public Confined {
            args = List.copyOf(args);
            env = List.copyOf(env);
        }
    }

    /**
     * Spec 177 (D-213): hidden paths one run may read anyway, read-only.
     *
     * @param home home paths from the user's own tool definition ({@code "reads"}): one that is a hidden path or lies inside
     *     one, as written and through no link below the home, is read back ({@link #hidden}); every one is in a Linux
     *     child's root (spec 197)
     * @param workspace deny globs of workspace files that stay readable, from the same place
     * @param deniedFiles every deny-listed workspace file stays readable: git alone, which runs no repository program
     *     (D-052) and would otherwise see tracked files as changed
     */
    public record Reads(List<Path> home, List<String> workspace, boolean deniedFiles) {

        public static final Reads NONE = new Reads(List.of(), List.of(), false);
        public static final Reads DENIED_FILES = new Reads(List.of(), List.of(), true);

        public Reads {
            home = List.copyOf(home);
            workspace = List.copyOf(workspace);
        }
    }

    /**
     * How a sandboxed child reaches the egress proxy: {@code 127.0.0.1:port} inside the sandbox. On
     * Linux the {@link ProxyBridge} forwards that port to {@code socket}, which the proxy serves.
     */
    public record ProxyRoute(int port, Path socket, String user, String password, String caller) {

        /** The main agent's route. */
        public ProxyRoute(int port, Path socket, String user, String password) {
            this(port, socket, user, password, "main");
        }

        /**
         * Maven's proxy settings for this route's caller, next to the socket: each caller's own file, holding only its own
         * credentials (security review of spec 128).
         */
        public Path settingsFile() {
            return callerDir().resolve("maven-settings.xml");
        }

        /**
         * Spec 185 (D-221): this caller's {@code user:password}, next to its Maven settings, for the Linux bridge to add to a
         * request that comes without credentials.
         */
        public Path authFile() {
            return callerDir().resolve("proxy-auth");
        }

        /** The folder of this caller's own files, under {@link #callersDir}; only its own runs see it. */
        public Path callerDir() {
            return callersDir().resolve(caller.replaceAll("[^a-z0-9-]", "_"));
        }

        /** The folder of every caller's own files, next to the socket; hidden from runs except their caller's folder. */
        public Path callersDir() {
            return socket.getParent().resolve("callers");
        }

        @Override
        public String toString() {
            return "ProxyRoute[port=" + port + ", socket=" + socket + ", caller=" + caller + "]";
        }
    }

    /**
     * What one run may do beyond the base policy.
     *
     * @param writable extra folders the child may write (they must exist)
     * @param network whether the child may connect to the proxy port
     * @param loopback whether the child may also listen on and connect to any loopback port; on
     *     macOS only Gradle gets this, for its daemon (D-050, an Article V exception). Linux ignores
     *     it: loopback there is private to the sandbox anyway
     * @param semaphores whether the child may open POSIX named semaphores; on macOS only the model helper gets this,
     *     since a native image's signal dispatcher needs one there (spec 075, D-108). Linux ignores it
     * @param serves a port the child serves on that the user's computer may connect to (spec 093, D-126), or 0. On macOS
     *     the child may listen on it; on Linux the bridge connects {@code serveSocket} to it inside the sandbox
     * @param serveSocket where the bridge listens for those connections (Linux); its folder is bound into this run only
     * @param userTemp whether the child may write the user's own temp folder on macOS ({@code /var/folders/…/T}), which
     *     native-image and the C compiler it runs use whatever {@code TMPDIR} says (spec 101, D-134). Linux ignores it:
     *     there every child has a private {@code /tmp}
     * @param noWorkspace the child gets no workspace (spec 153, D-189): it can't write it, and can't read it either
     *     unless something it runs or opens lies inside it ({@link #hidesWorkspace}). For the model helper, which reads its
     *     requests on stdin and needs only its weights, its kernel cache and its temp folder
     */
    public record Grants(
            List<Path> writable,
            boolean network,
            boolean loopback,
            boolean semaphores,
            int serves,
            Path serveSocket,
            boolean userTemp,
            boolean noWorkspace,
            Reads reads,
            Confined confined) {

        public static final Grants NONE = new Grants(List.of(), false, false);

        public Grants(
                List<Path> writable,
                boolean network,
                boolean loopback,
                boolean semaphores,
                int serves,
                Path serveSocket,
                boolean userTemp,
                boolean noWorkspace,
                Reads reads) {
            this(
                    writable,
                    network,
                    loopback,
                    semaphores,
                    serves,
                    serveSocket,
                    userTemp,
                    noWorkspace,
                    reads,
                    Confined.NONE);
        }

        public Grants(
                List<Path> writable,
                boolean network,
                boolean loopback,
                boolean semaphores,
                int serves,
                Path serveSocket,
                boolean userTemp,
                boolean noWorkspace) {
            this(writable, network, loopback, semaphores, serves, serveSocket, userTemp, noWorkspace, Reads.NONE);
        }

        public Grants(
                List<Path> writable,
                boolean network,
                boolean loopback,
                boolean semaphores,
                int serves,
                Path serveSocket,
                boolean userTemp) {
            this(writable, network, loopback, semaphores, serves, serveSocket, userTemp, false);
        }

        public Grants(
                List<Path> writable,
                boolean network,
                boolean loopback,
                boolean semaphores,
                int serves,
                Path serveSocket) {
            this(writable, network, loopback, semaphores, serves, serveSocket, false);
        }

        public Grants(List<Path> writable, boolean network, boolean loopback) {
            this(writable, network, loopback, false);
        }

        public Grants(List<Path> writable, boolean network, boolean loopback, boolean semaphores) {
            this(writable, network, loopback, semaphores, 0, null);
        }

        public Grants {
            writable = List.copyOf(writable);
            java.util.Objects.requireNonNull(reads, "reads");
            java.util.Objects.requireNonNull(confined, "confined");
            if (loopback && !network) {
                throw new IllegalArgumentException("loopback needs network");
            }
            if (serves != 0 && (serves < 1024 || serves > 65535)) {
                throw new IllegalArgumentException("serves must be a port from 1024 to 65535");
            }
        }

        /** The same grants, serving {@code port} through {@code socket}. */
        public Grants serving(int port, Path socket) {
            return new Grants(
                    writable, network, loopback, semaphores, port, socket, userTemp, noWorkspace, reads, confined);
        }

        /** The same grants, without the workspace (spec 153). */
        public Grants withoutWorkspace() {
            return new Grants(
                    writable, network, loopback, semaphores, serves, serveSocket, userTemp, true, reads, confined);
        }

        /** The same grants, with the user's temp folder writable on macOS (spec 101, D-134). */
        public Grants withUserTemp() {
            return new Grants(
                    writable, network, loopback, semaphores, serves, serveSocket, true, noWorkspace, reads, confined);
        }

        /** The same grants, reading these hidden paths back (spec 177). */
        public Grants withReads(Reads r) {
            return new Grants(
                    writable, network, loopback, semaphores, serves, serveSocket, userTemp, noWorkspace, r, confined);
        }

        /** The same grants, with these values of the run confined (review A1 of PR #308). */
        public Grants withConfined(Confined c) {
            return new Grants(
                    writable, network, loopback, semaphores, serves, serveSocket, userTemp, noWorkspace, reads, c);
        }

        public Grants(List<Path> writable, boolean network) {
            this(writable, network, false);
        }
    }

    public enum Mechanism {
        SEATBELT,
        BUBBLEWRAP,
        NONE;

        public String wire() {
            return name().toLowerCase(Locale.ROOT);
        }
    }

    private final Policy policy;
    private final Mechanism mechanism;
    private final String reason;
    private final ProxyRoute route;
    private final List<String> bridge;
    /** Security review of spec 128: the proxy password for a caller other than main, so its processes' questions name it. */
    private final java.util.function.Function<String, String> callers;

    private ChildSandbox(Policy policy, Mechanism mechanism, String reason) {
        this(policy, mechanism, reason, null, List.of());
    }

    private ChildSandbox(Policy policy, Mechanism mechanism, String reason, ProxyRoute route, List<String> bridge) {
        this(policy, mechanism, reason, route, bridge, null);
    }

    private ChildSandbox(
            Policy policy,
            Mechanism mechanism,
            String reason,
            ProxyRoute route,
            List<String> bridge,
            java.util.function.Function<String, String> callers) {
        this.policy = policy;
        this.mechanism = mechanism;
        this.reason = reason;
        this.route = route;
        this.bridge = List.copyOf(bridge);
        this.callers = callers;
    }

    /**
     * The same sandbox, with a network path to the proxy for runs whose {@link Grants} ask for it.
     *
     * @param bridgeCommand how to start {@link ProxyBridge} inside the sandbox (Linux); see {@link #selfBridgeCommand}
     */
    public ChildSandbox withProxy(ProxyRoute route, List<String> bridgeCommand) {
        return new ChildSandbox(policy, mechanism, reason, route, bridgeCommand, callers);
    }

    /**
     * The same sandbox, giving a process started for a caller other than main ({@link dev.jharness.security.Caller}) that
     * caller's own proxy password: the proxy then knows whose connection it is, and the process never sees main's.
     */
    public ChildSandbox withCallers(java.util.function.Function<String, String> passwords) {
        return new ChildSandbox(policy, mechanism, reason, route, bridge, passwords);
    }

    /** The proxy route for the caller on this thread, or null when runs can't have network. */
    public ProxyRoute route() {
        String c = dev.jharness.security.Caller.current();
        if (route == null || callers == null || c.equals("main")) {
            return route;
        }
        return new ProxyRoute(route.port(), route.socket(), route.user(), callers.apply(c), c);
    }

    /**
     * How this program starts itself as the bridge: the native binary with {@link ProxyBridge#FLAG},
     * or on the JVM the same {@code java} and class path.
     */
    public static List<String> selfBridgeCommand() {
        if ("runtime".equals(System.getProperty("org.graalvm.nativeimage.imagecode"))) {
            String exe = ProcessHandle.current()
                    .info()
                    .command()
                    .orElseThrow(() -> new IllegalStateException("cannot find this program's path"));
            return List.of(exe, ProxyBridge.FLAG);
        }
        return List.of(
                Path.of(System.getProperty("java.home"), "bin", "java").toString(),
                "-XX:-UsePerfData",
                "-XX:TieredStopAtLevel=1",
                "-cp",
                System.getProperty("java.class.path"),
                ProxyBridge.class.getName());
    }

    /**
     * Picks the mechanism for this OS and probes it once: {@code /usr/bin/true} must run inside it, and
     * {@code /usr/bin/touch} on a path outside the workspace must fail, so a sandbox that allows
     * everything is caught too.
     */
    public static ChildSandbox detect(Policy policy) {
        return detect(policy, System.getProperty("os.name", ""));
    }

    static ChildSandbox detect(Policy policy, String osName) {
        Policy real = real(policy);
        String os = osName.toLowerCase(Locale.ROOT);
        Mechanism m;
        if (os.contains("mac")) {
            m = Mechanism.SEATBELT;
            if (!Files.isExecutable(SANDBOX_EXEC)) {
                return unavailable(real, m, SANDBOX_EXEC + " is missing");
            }
        } else if (os.contains("linux")) {
            m = Mechanism.BUBBLEWRAP;
            if (!Files.isExecutable(BWRAP)) {
                return unavailable(
                        real, m, "bubblewrap is not installed; install it (for example: sudo apt install bubblewrap)");
            }
            try {
                Files.createDirectories(real.workspace().resolve(".jharness"));
            } catch (IOException e) {
                return unavailable(
                        real, m, "cannot create " + real.workspace().resolve(".jharness") + ": " + e.getMessage());
            }
        } else {
            return unavailable(
                    real, Mechanism.NONE, "no OS sandbox for " + osName + "; JHarness runs no processes here");
        }
        ChildSandbox s = new ChildSandbox(real, m, null);
        // The probes read nothing, so they skip the walk for deny-listed files (spec 177): too many of them refuse a
        // run, not the sandbox.
        Grants probing = Grants.NONE.withReads(Reads.DENIED_FILES);
        List<String> probeTrue;
        try {
            probeTrue = s.wrap(List.of(TRUE.toString()), real.workspace(), probing);
        } catch (OperationException e) {
            // Spec 194: the host's sockets can't be listed, or too many are in reach.
            return unavailable(real, m, e.getMessage());
        }
        ProcessRunner.Probe p = ProcessRunner.probe(probeTrue, real.workspace(), Duration.ofSeconds(15));
        if (p.exitCode() != 0) {
            String why = m.wire() + " did not start a process (exit " + p.exitCode() + "): " + clip(p.output());
            if (m == Mechanism.BUBBLEWRAP) {
                why +=
                        "; bubblewrap needs unprivileged user namespaces. On Ubuntu 24.04 allow them for bwrap only with an AppArmor"
                                + " profile (see the JHarness README), or for every program with: sudo sysctl kernel.apparmor_restrict_unprivileged_userns=0";
            }
            return unavailable(real, m, why);
        }
        // Spec 101: under bubblewrap the session's folder is inside the child's private /tmp, where a write succeeds
        // and
        // vanishes; the workspace's read-only .jharness folder is the write it must refuse there.
        String probe = "jharness-probe-" + Long.toHexString(System.nanoTime());
        Path outside = m == Mechanism.BUBBLEWRAP
                ? real.workspace().resolve(".jharness").resolve(probe)
                : real.tmp().getParent().resolve(probe);
        ProcessRunner.Probe w = ProcessRunner.probe(
                s.wrap(List.of(TOUCH.toString(), outside.toString()), real.workspace(), probing),
                real.workspace(),
                Duration.ofSeconds(15));
        if (m == Mechanism.BUBBLEWRAP) {
            // Spec 201 (review F2): checked once, at start, so the session can say what it means.
            var _ = descriptorBindsUnsupported();
        }
        if (w.exitCode() == 0 || Files.exists(outside)) {
            try {
                Files.deleteIfExists(outside);
            } catch (IOException e) {
                // reported below
            }
            return unavailable(real, m, m.wire() + " did not stop a write outside the workspace");
        }
        return s;
    }

    private static ChildSandbox unavailable(Policy p, Mechanism m, String reason) {
        return new ChildSandbox(p, m, reason);
    }

    private static Policy real(Policy p) {
        try {
            return new Policy(
                    p.workspace().toRealPath(),
                    p.tmp().toRealPath(),
                    p.hidden().stream().map(ChildSandbox::realOrAbsolute).toList(),
                    p.deny(),
                    p.state(),
                    p.readable());
        } catch (IOException e) {
            throw new UncheckedIOException("sandbox folders must exist: " + e.getMessage(), e);
        }
    }

    /** The user's own temp folder, which {@code java.io.tmpdir} names on macOS (spec 101, D-134). */
    static java.util.Optional<Path> userTemp(Policy p) {
        String t = System.getProperty("java.io.tmpdir");
        return t == null || t.isBlank()
                ? java.util.Optional.empty()
                : userTemp(Path.of(t), Path.of(System.getProperty("user.home")), p.workspace());
    }

    /**
     * {@code tmpdir} as a real folder, unless it is {@code /} or holds the home or the workspace: a grant meant for
     * temporary files must never open those.
     */
    static java.util.Optional<Path> userTemp(Path tmpdir, Path home, Path workspace) {
        if (!Files.isDirectory(tmpdir)) {
            return java.util.Optional.empty();
        }
        Path t = realOrAbsolute(tmpdir);
        if (t.getParent() == null
                || realOrAbsolute(home).startsWith(t)
                || realOrAbsolute(workspace).startsWith(t)) {
            return java.util.Optional.empty();
        }
        return java.util.Optional.of(t);
    }

    private static Path realOrAbsolute(Path p) {
        try {
            return p.toRealPath();
        } catch (IOException e) {
            return p.toAbsolutePath().normalize();
        }
    }

    private static String clip(String s) {
        String t = s.strip();
        return t.length() > 300 ? t.substring(0, 300) + "…" : t;
    }

    public boolean available() {
        return reason == null;
    }

    public Mechanism mechanism() {
        return mechanism;
    }

    /** Why the sandbox is unavailable and how to fix it; null when available. */
    public String reason() {
        return reason;
    }

    public Policy policy() {
        return policy;
    }

    /** Extra environment for every child: {@code TMPDIR} is the private temp folder. */
    Map<String, String> env() {
        return Map.of("TMPDIR", policy.tmp().toString());
    }

    /** The argv that runs {@code argv} inside the sandbox, with {@code cwd} as its working folder. */
    List<String> wrap(List<String> argv, Path cwd) {
        return wrap(argv, cwd, Grants.NONE);
    }

    List<String> wrap(List<String> argv, Path cwd, Grants g) {
        return wrap(argv, cwd, g, Map.of());
    }

    /**
     * {@link #wrap(List, Path, Grants)}, for a run with this environment: on Linux its {@code PATH} and the paths in it are
     * part of the child's root (spec 197).
     */
    List<String> wrap(List<String> argv, Path cwd, Grants g, Map<String, String> env) {
        return wrap(argv, cwd, g, env, null);
    }

    /**
     * Spec 201: what {@link ProcessRunner} starts. The argv as {@link #wrap(List, Path, Grants, Map)} gives it, but on Linux
     * the paths the run reads back ({@code reads}, {@code processes.readable}, deny-listed workspace files) are opened
     * here without following links and bound by descriptor, so a link swapped in after the checks can't choose what is
     * bound (F-13). Close it once the child has started.
     *
     * @param beforeOpen runs before each of those opens (a test hook)
     * @throws OperationException when one of them changed, or this host can't bind by descriptor
     */
    Launch prepare(List<String> argv, Path cwd, Grants g, Map<String, String> env, Runnable beforeOpen) {
        if (mechanism != Mechanism.BUBBLEWRAP) {
            return new Launch(wrap(argv, cwd, g, env), null);
        }
        ReadsDescriptors fds = new ReadsDescriptors(beforeOpen);
        try {
            List<String> a = wrap(argv, cwd, g, env, fds);
            if (!fds.isEmpty()) {
                java.util.Optional<String> why = descriptorBindsUnsupported();
                if (why.isPresent()) {
                    throw new OperationException("cannot run a program that reads back paths here: " + why.get());
                }
            }
            return new Launch(a, fds);
        } catch (RuntimeException e) {
            fds.close();
            throw e;
        }
    }

    /**
     * Spec 201: a child's argv and the descriptors bubblewrap binds ({@code null} or empty when none). Closing it closes
     * JHarness's copies of them.
     */
    record Launch(List<String> argv, ReadsDescriptors descriptors) implements AutoCloseable {
        Launch {
            argv = List.copyOf(argv);
        }

        boolean byDescriptor() {
            return descriptors != null && !descriptors.isEmpty();
        }

        @Override
        public void close() {
            if (descriptors != null) {
                descriptors.close();
            }
        }
    }

    /**
     * Spec 201 (review F2): why this host can't bind by descriptor (bubblewrap before 0.8, a C library without
     * {@code addclosefrom_np}), checked once, at the first sandbox's detection; empty when it can. Where it can't,
     * {@code processes.readable} folders are bound by path (F-13's risk, said in a start-up notice) and a run with a
     * tool's {@code reads} or a read-back workspace file is refused.
     */
    static java.util.Optional<String> descriptorBindsUnsupported() {
        java.util.Optional<String> d = descriptorBinds;
        if (d == null) {
            d = DescriptorSpawn.unsupported().or(ChildSandbox::bubblewrapTooOld);
            descriptorBinds = d;
        }
        return d;
    }

    private static volatile java.util.Optional<String> descriptorBinds;

    /** Tests only: why {@link #descriptorBindsUnsupported} says it can't; null checks the host again. */
    static void descriptorBindsForTests(String unsupported) {
        descriptorBinds = unsupported == null ? null : java.util.Optional.of(unsupported);
    }

    /**
     * Spec 201 (review F2): the start-up notice when this bubblewrap sandbox can't bind by descriptor, naming why and
     * F-13's risk; empty otherwise.
     */
    public java.util.Optional<String> descriptorBindNotice() {
        if (mechanism != Mechanism.BUBBLEWRAP || reason != null) {
            return java.util.Optional.empty();
        }
        return descriptorBindsUnsupported()
                .map(why -> "The OS sandbox can't bind paths by descriptor here: " + why + ". Folders in"
                        + " processes.readable are bound by path, so a process that swaps one for a link just as a run starts could show"
                        + " that run a hidden file (threat model F-13); a tool's reads entries and deny-listed files read back are refused."
                        + " Install bubblewrap 0.8 or later, with glibc 2.34 or later, to close this");
    }

    /** Why this host's bubblewrap has no {@code --ro-bind-fd}, read once; empty when it has it. */
    private static java.util.Optional<String> bubblewrapTooOld() {
        String v = bubblewrapTooOld;
        if (v == null) {
            ProcessRunner.Probe p = ProcessRunner.probe(
                    List.of(BWRAP.toString(), "--version"), BWRAP.getRoot(), Duration.ofSeconds(15));
            String why = p.exitCode() == 0
                    ? ReadsDescriptors.tooOld(p.output())
                    : "bubblewrap --version failed: " + clip(p.output());
            v = why == null ? "" : why;
            bubblewrapTooOld = v;
        }
        return v.isEmpty() ? java.util.Optional.empty() : java.util.Optional.of(v);
    }

    private static volatile String bubblewrapTooOld;

    private List<String> wrap(List<String> argv, Path cwd, Grants g, Map<String, String> env, ReadsDescriptors fds) {
        // The caller's route, taken once: the binds, the profile and the bridge all follow the caller on this thread,
        // as
        // the run's environment and Maven settings do (security review of spec 128).
        ProxyRoute route = route();
        if (g.network() && route == null) {
            throw new OperationException("this run needs the network, but the session has no egress proxy");
        }
        Grants real = new Grants(
                g.writable().stream().map(ChildSandbox::realOrAbsolute).toList(),
                g.network(),
                g.loopback(),
                g.semaphores(),
                g.serves(),
                g.serveSocket(),
                g.userTemp(),
                g.noWorkspace(),
                g.reads(),
                g.confined());
        boolean hide = hidesWorkspace(policy, real, argv, cwd);
        List<String> out = new ArrayList<>();
        switch (mechanism) {
            case SEATBELT -> {
                out.add(SANDBOX_EXEC.toString());
                out.add("-p");
                out.add(seatbeltProfile(
                        policy, real, route, real.userTemp() ? userTemp(policy) : java.util.Optional.empty(), hide));
                out.add("--");
            }
            case BUBBLEWRAP -> {
                if (real.network() && !bridge.isEmpty()) {
                    // Before the binds: the caller's folder is bound into the run only when it exists.
                    writeAuthFile(route);
                }
                Grants given = new Grants(
                        writableAsGiven(g.writable()),
                        real.network(),
                        real.loopback(),
                        real.semaphores(),
                        real.serves(),
                        real.serveSocket(),
                        real.userTemp(),
                        real.noWorkspace(),
                        real.reads(),
                        real.confined());
                // Spec 194: the host's sockets, read for each run, so a service started during the session is covered
                // too.
                HostSockets sockets = HostSockets.ofThisHost();
                // Spec 197: the child's root, from what this run starts (the bridge included), its environment and
                // grants.
                boolean bridged = real.network() || real.serves() != 0;
                RootAllowlist root = allowlist(
                        policy, given, bridged ? List.of(bridge, argv) : List.of(argv), env, sockets.folders());
                out.addAll(bubblewrapArgs(
                        policy,
                        cwd,
                        given,
                        route,
                        namedUnder(argv, sockets.folders(), real.confined().args()),
                        hide,
                        sockets,
                        root,
                        fds));
                out.add("--");
                if (real.network() || real.serves() != 0) {
                    if (bridge.isEmpty()) {
                        throw new OperationException("this run needs the network, but there is no proxy bridge");
                    }
                    out.addAll(bridge);
                    out.addAll(
                            real.network()
                                    ? List.of(
                                            route.socket().toString(),
                                            Integer.toString(route.port()),
                                            ProxyBridge.AUTH,
                                            route.authFile().toString())
                                    : List.of("-", "0"));
                    if (real.serves() != 0) {
                        out.addAll(List.of(
                                ProxyBridge.SERVE, real.serveSocket().toString(), Integer.toString(real.serves())));
                    }
                    out.add("--");
                }
            }
            case NONE -> throw new OperationException(reason);
        }
        out.addAll(argv);
        return out;
    }

    /**
     * Spec 197 (D-227): the folders a bubblewrap child's root holds for this run: the system's, the toolchain's from its argv
     * and environment, the home's defaults, {@code processes.readable} and the tool's own {@code reads} (one inside a hidden
     * folder is hidden again with the folder and bound back after it, as before).
     */
    static RootAllowlist allowlist(
            Policy p, Grants g, List<List<String>> commands, Map<String, String> env, List<Path> runtime) {
        List<Path> readable = new ArrayList<>(p.readable());
        List<Path> toolReads = new ArrayList<>();
        for (Path r : g.reads().home()) {
            readable.add(r.toAbsolutePath().normalize());
            toolReads.add(r.toAbsolutePath().normalize());
        }
        return RootAllowlist.ofCommands(
                userHome(), p.tmp(), runtime, readable, toolReads, commands, env, p.workspace(), g.confined());
    }

    /**
     * Spec 212 (D-248): whether {@code h} is JHarness's own folder: the session's, or the real user's {@code ~/.jharness}, as
     * written or where its links lead (the hidden paths are real).
     */
    static boolean jharnessFolder(Policy p, Path h) {
        Path user = userHome();
        for (Path j : java.util.Arrays.asList(p.state(), user == null ? null : user.resolve(".jharness"))) {
            if (j != null && (h.equals(j) || h.equals(realOrAbsolute(j)))) {
                return true;
            }
        }
        return false;
    }

    /**
     * Review R1 of PR #343 (spec 212, D-248): the links on the way to JHarness's folders (the workspace's {@code .jharness},
     * the session's, the real user's {@code ~/.jharness}, and any folder above them) that lie in one of {@code writable}.
     * A child may remove or rename such a link there, make a real folder in its place and plant settings that the next start
     * reads as the user's; a mount can't be put over a link, so bubblewrap can't stop it.
     */
    static List<Path> replaceableLinks(Policy p, List<Path> writable) {
        List<Path> roots = writable.stream().map(ChildSandbox::realOrAbsolute).toList();
        java.util.LinkedHashSet<Path> out = new java.util.LinkedHashSet<>();
        for (Path c : jharnessCandidates(p)) {
            Path abs = c.toAbsolutePath().normalize();
            Path cur = abs.getRoot();
            if (cur == null) {
                continue;
            }
            // Review R5 of PR #343: resolved as realpath(3) does, a name at a time, so every link on the way counts,
            // those where a link leads included; each is checked in the real folder that holds it.
            java.util.ArrayDeque<String> rest = new java.util.ArrayDeque<>();
            abs.forEach(n -> rest.addLast(n.toString()));
            int hops = 0;
            while (!rest.isEmpty()) {
                String n = rest.pollFirst();
                if (n.isEmpty() || n.equals(".")) {
                    continue;
                }
                if (n.equals("..")) {
                    Path up = cur.getParent();
                    cur = up == null ? cur : up;
                    continue;
                }
                Path q = cur.resolve(n);
                if (!Files.isSymbolicLink(q)) {
                    // Review R8 of PR #343: as the file system has it (on macOS a name written in another case is the
                    // same folder), so the folder a later link is in compares with the real writable folders.
                    cur = Files.exists(q, java.nio.file.LinkOption.NOFOLLOW_LINKS) ? realOrAbsolute(q) : q;
                    continue;
                }
                Path folder = cur;
                // And ignoring case, so a folder that couldn't be resolved still counts (as FilePolicy compares).
                if (roots.stream().anyMatch(r -> dev.jharness.security.FilePolicy.under(folder, r))) {
                    out.add(linkAsNamed(q));
                }
                Path target;
                try {
                    target = Files.readSymbolicLink(q);
                } catch (IOException e) {
                    break;
                }
                if (++hops > MAX_LINK_HOPS) {
                    break;
                }
                List<String> names = new ArrayList<>();
                target.forEach(x -> names.add(x.toString()));
                for (int k = names.size() - 1; k >= 0; k--) {
                    rest.addFirst(names.get(k));
                }
                if (target.isAbsolute() && target.getRoot() != null) {
                    cur = target.getRoot();
                }
            }
        }
        return List.copyOf(out);
    }

    /** Review R8 of PR #343: the link {@code q} itself, not followed, with its name in the case the file system keeps. */
    private static Path linkAsNamed(Path q) {
        try {
            return q.toRealPath(java.nio.file.LinkOption.NOFOLLOW_LINKS);
        } catch (IOException e) {
            return q;
        }
    }

    /** Review R5 of PR #343: links followed at most this often on one path, as the kernel's 40 (ELOOP). */
    static final int MAX_LINK_HOPS = 40;

    /** Spec 212: the workspace's {@code .jharness}, the session's JHarness folder and the real user's, as written. */
    private static List<Path> jharnessCandidates(Policy p) {
        Path user = userHome();
        List<Path> out = new ArrayList<>();
        for (Path c : java.util.Arrays.asList(
                p.workspace().resolve(".jharness"), p.state(), user == null ? null : user.resolve(".jharness"))) {
            if (c != null) {
                out.add(c);
            }
        }
        return out;
    }

    /**
     * Review R6 of PR #343: the session's or the real user's JHarness folder when it doesn't exist and the folder it
     * would be made in lies in one of {@code writable} (the user's, with the test option {@code --home}): a child could
     * make it there with settings of its own. Empty if none.
     */
    static java.util.Optional<Path> makeableJharnessFolder(Policy p, List<Path> writable) {
        List<Path> roots = writable.stream().map(ChildSandbox::realOrAbsolute).toList();
        Path user = userHome();
        for (Path c : java.util.Arrays.asList(p.state(), user == null ? null : user.resolve(".jharness"))) {
            if (c == null || Files.exists(c, java.nio.file.LinkOption.NOFOLLOW_LINKS)) {
                continue;
            }
            Path up = c.toAbsolutePath().normalize().getParent();
            Path name = c.getFileName();
            if (up == null || name == null) {
                continue;
            }
            Path there = realOrAbsolute(up).resolve(name);
            if (roots.stream().anyMatch(r -> dev.jharness.security.FilePolicy.under(there, r))) {
                return java.util.Optional.of(c);
            }
        }
        return java.util.Optional.empty();
    }

    /** The real user's home, which every child gets as {@code HOME} ({@link ProcessRunner}). */
    static Path userHome() {
        String h = System.getProperty("user.home");
        return h == null || h.isBlank() ? null : Path.of(h).toAbsolutePath().normalize();
    }

    /**
     * Review A5 of PR #308: daemons' socket folders inside the system folders a child's root holds, which the host's listing
     * alone would cover: the Nix daemon's, through which a child could have builds run outside the sandbox.
     */
    static final List<Path> SOCKET_FOLDERS = List.of(Path.of("/nix/var/nix/daemon-socket"));

    /**
     * The {@code candidates} that are folders in {@code root}, which a child gets empty; not one the user's
     * {@code processes.readable} names, or holds.
     */
    static List<Path> socketFolderCovers(RootAllowlist root, List<Path> readable, List<Path> candidates) {
        List<Path> out = new ArrayList<>();
        for (Path c : candidates) {
            if (Files.isDirectory(c, java.nio.file.LinkOption.NOFOLLOW_LINKS)
                    && root.shows(c)
                    && !HostSockets.underAny(c, readable)) {
                out.add(c);
            }
        }
        return out;
    }

    /** Spec 197: at most this many paths a failed run's output names are checked, and this many reported. */
    static final int UNLISTED_SCANNED = 200;

    static final int UNLISTED_SHOWN = 5;

    private static final java.util.regex.Pattern ABSOLUTE =
            java.util.regex.Pattern.compile("(?<![\\w.~$-])(/[\\w.@+~-]++(?:/[\\w.@+~-]++)*+)");

    /**
     * Spec 197 (D-227): paths a failed run's output names that exist on this machine but outside everything its child's
     * root holds, such as a toolchain's folder the allowlist didn't find. Empty on macOS, where Seatbelt reads everything
     * outside the hidden paths. Hidden paths aren't named: their hint is spec 177's.
     */
    List<String> unlisted(List<String> argv, Path cwd, Grants g, Map<String, String> env, String output) {
        if (mechanism != Mechanism.BUBBLEWRAP || output == null || output.isEmpty()) {
            return List.of();
        }
        List<Path> runtime = HostSockets.runtimeFolders();
        boolean bridged = g.network() || g.serves() != 0;
        RootAllowlist root = allowlist(policy, g, bridged ? List.of(bridge, argv) : List.of(argv), env, runtime);
        List<Path> seen = new ArrayList<>(List.of(policy.workspace(), policy.tmp(), realOrAbsolute(cwd)));
        g.writable().forEach(w -> seen.add(realOrAbsolute(w)));
        List<Path> own = new ArrayList<>(RootAllowlist.OWN);
        own.add(HostSockets.RUN);
        own.addAll(runtime);
        // Review A3 of PR #308: never the home or a folder above it, nor JHarness's own folder: the setting refuses
        // them.
        List<Path> homes = new ArrayList<>();
        for (Path h : java.util.Arrays.asList(
                policy.state() == null ? null : policy.state().getParent(), userHome())) {
            if (h != null) {
                homes.add(h.toAbsolutePath().normalize());
                homes.add(realOrAbsolute(h));
            }
        }
        List<Path> state = homes.stream().map(h -> h.resolve(".jharness")).toList();
        java.util.LinkedHashSet<String> out = new java.util.LinkedHashSet<>();
        var m = ABSOLUTE.matcher(output);
        int scanned = 0;
        while (m.find() && scanned++ < UNLISTED_SCANNED && out.size() < UNLISTED_SHOWN) {
            String s = m.group(1);
            while (s.length() > 1 && (s.endsWith(".") || s.endsWith("-"))) {
                s = s.substring(0, s.length() - 1);
            }
            Path p;
            try {
                p = Path.of(s).normalize();
            } catch (java.nio.file.InvalidPathException e) {
                continue;
            }
            if (p.getNameCount() == 0
                    || HostSockets.underAny(p, own)
                    || HostSockets.underAny(p, policy.hidden())
                    || !Files.exists(p, java.nio.file.LinkOption.NOFOLLOW_LINKS)) {
                continue;
            }
            Path r = realOrAbsolute(p);
            Path pp = p;
            if (root.shows(r)
                    || root.shows(p)
                    || HostSockets.underAny(r, seen)
                    || HostSockets.underAny(r, policy.hidden())
                    || HostSockets.underAny(r, own)
                    || HostSockets.underAny(p, state)
                    || HostSockets.underAny(r, state)
                    || homes.stream().anyMatch(h -> h.startsWith(pp) || h.startsWith(r))) {
                continue;
            }
            out.add(p.toString());
        }
        return List.copyOf(out);
    }

    /** Spec 185: the caller's credentials for the bridge, owner-only, written whole (D-221). */
    static void writeAuthFile(ProxyRoute route) {
        Path f = route.authFile();
        try {
            Files.createDirectories(route.callerDir());
            Path t = Files.createTempFile(
                    route.callerDir(),
                    "proxy-auth",
                    ".tmp",
                    PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rw-------")));
            Files.writeString(t, route.user() + ":" + route.password(), StandardCharsets.UTF_8);
            Files.move(t, f, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
        } catch (IOException e) {
            throw new UncheckedIOException("cannot write " + f, e);
        }
    }

    /**
     * Spec 177: what one run can't read. {@code paths}: the home list without what the run reads back, and the deny-listed
     * workspace files; {@code back}: paths the run reads back inside a hidden folder, bound or allowed again read-only;
     * {@code readOnly}: deny-listed workspace files the run reads back, which it still can't write; {@code pins} (spec 210,
     * D-247): the folders between a folder the run may write and each of those paths, which the run can't rename, remove
     * or change, so it can't move a hidden file out of its own or another run's sight.
     */
    record Hidden(List<Path> paths, List<Path> back, List<Path> readOnly, List<Path> pins, List<Path> writable) {
        /** Whether {@code h} lies in a folder the run may write, where another child can change it as the run starts. */
        boolean inWritable(Path h) {
            Path hn = h.toAbsolutePath().normalize();
            return writable.stream()
                    .map(w -> w.toAbsolutePath().normalize())
                    .anyMatch(w -> hn.startsWith(w) && !hn.equals(w));
        }
    }

    static Hidden hidden(Policy p, Grants g, boolean hideWorkspace) {
        // Review A2 of PR #308: an entry un-hides only as written, through no link below the home; a link a build
        // planted
        // (~/.npm/extra -> ~/.ssh) would otherwise choose what it un-hides. Other entries only add to a Linux child's
        // root.
        Path home = p.state() != null ? p.state().getParent() : userHome();
        List<Path> unhiding = g.reads().home().stream()
                .filter(r -> home != null && linkFreeBelow(r, home))
                .toList();
        List<Path> reads = new ArrayList<>();
        for (Path r : unhiding) {
            reads.add(r.toAbsolutePath().normalize());
            reads.add(realOrAbsolute(r));
        }
        List<Path> paths = new ArrayList<>();
        for (Path h : p.hidden()) {
            if (!reads.contains(h)) {
                paths.add(h);
            }
        }
        List<Path> back = new ArrayList<>();
        for (Path r : unhiding) {
            Path real = realOrAbsolute(r);
            if (paths.stream().anyMatch(h -> real.startsWith(h) && !real.equals(h)) && !back.contains(real)) {
                back.add(real);
            }
        }
        List<Path> readOnly = new ArrayList<>();
        if (!hideWorkspace && !g.reads().deniedFiles()) {
            paths.addAll(deniedInWorkspace(p, g.reads().workspace(), readOnly));
        }
        List<Path> writable = new ArrayList<>();
        if (!hideWorkspace && !g.noWorkspace()) {
            writable.add(p.workspace());
        }
        writable.add(p.tmp());
        writable.addAll(g.writable());
        List<Path> all = new ArrayList<>(paths);
        all.addAll(back);
        all.addAll(readOnly);
        List<Path> pins = pins(all, writable, p.workspace().resolve(".jharness"));
        // Review F6 of PR #336: every bind counts, the paths read back inside hidden folders too.
        if (paths.size() + back.size() + readOnly.size() + pins.size() > MAX_HIDDEN_FILES) {
            throw new OperationException("this run would hide or read back "
                    + (paths.size() + back.size() + readOnly.size()) + " paths and keep " + pins.size()
                    + " folders on the way to them in place, more than " + MAX_HIDDEN_FILES
                    + " in all; the OS sandbox can't hide them all"
                    + " safely, so nothing runs. Narrow files.deny, or move the files out of the workspace");
        }
        return new Hidden(List.copyOf(paths), List.copyOf(back), List.copyOf(readOnly), pins, List.copyOf(writable));
    }

    /**
     * Spec 210 (D-247): each folder strictly between a folder in {@code writable} and one of {@code paths}, parents first,
     * none in {@code readOnlyDir} (the workspace's {@code .jharness}, which no child writes). A path given through a link is
     * taken as it is; the paths here are real.
     */
    static List<Path> pins(List<Path> paths, List<Path> writable, Path readOnlyDir) {
        java.util.TreeSet<Path> out = new java.util.TreeSet<>();
        for (Path h : paths) {
            Path hn = h.toAbsolutePath().normalize();
            for (Path w : writable) {
                Path wn = w.toAbsolutePath().normalize();
                if (!hn.startsWith(wn) || hn.equals(wn)) {
                    continue;
                }
                for (Path d = hn.getParent(); d != null && !d.equals(wn) && d.startsWith(wn); d = d.getParent()) {
                    if (!d.startsWith(readOnlyDir)) {
                        out.add(d);
                    }
                }
            }
        }
        return List.copyOf(out);
    }

    /** Whether {@code r} lies below {@code home}, as written, with no link from there down to it, itself included. */
    static boolean linkFreeBelow(Path r, Path home) {
        Path rn = r.toAbsolutePath().normalize();
        Path hn = home.toAbsolutePath().normalize();
        if (!rn.startsWith(hn) || rn.equals(hn)) {
            return false;
        }
        Path cur = hn;
        for (Path part : hn.relativize(rn)) {
            cur = cur.resolve(part);
            if (Files.isSymbolicLink(cur)) {
                return false;
            }
        }
        return true;
    }

    /**
     * Spec 177, F-02: the workspace's files and folders on the deny list, except {@code keep}, {@code .git} (which builds
     * and git read) and, since spec 213 (D-249), what a real {@code node_modules} or {@code target} folder holds.
     * Links are not followed; a folder on the list is one entry. More than {@link #MAX_HIDDEN_FILES} fail closed.
     */
    static List<Path> deniedInWorkspace(Policy p, List<String> keep) {
        return deniedInWorkspace(p, keep, new ArrayList<>());
    }

    /** As above; the deny-listed files that {@code keep} leaves readable go to {@code kept}. */
    static List<Path> deniedInWorkspace(Policy p, List<String> keep, List<Path> kept) {
        DenyList readable = DenyList.only(keep);
        Path ws = p.workspace();
        List<Path> out = new ArrayList<>();
        try {
            Files.walkFileTree(ws, new java.nio.file.SimpleFileVisitor<>() {
                @Override
                public java.nio.file.FileVisitResult preVisitDirectory(
                        Path dir, java.nio.file.attribute.BasicFileAttributes attrs) {
                    if (dir.equals(ws)) {
                        return java.nio.file.FileVisitResult.CONTINUE;
                    }
                    if (".git".equals(String.valueOf(dir.getFileName()))) {
                        return java.nio.file.FileVisitResult.SKIP_SUBTREE;
                    }
                    if (denied(dir)) {
                        add(dir, false);
                        return java.nio.file.FileVisitResult.SKIP_SUBTREE;
                    }
                    if (buildFolder(dir)) {
                        // Spec 213 (D-249): what a build folder holds is neither hidden nor held in place, so
                        // builds and package managers remove and remake it. A real folder only: no link is followed.
                        return java.nio.file.FileVisitResult.SKIP_SUBTREE;
                    }
                    return java.nio.file.FileVisitResult.CONTINUE;
                }

                @Override
                public java.nio.file.FileVisitResult visitFile(
                        Path f, java.nio.file.attribute.BasicFileAttributes attrs) {
                    if (!".git".equals(String.valueOf(f.getFileName())) && denied(f)) {
                        add(f, attrs.isSymbolicLink());
                    }
                    return java.nio.file.FileVisitResult.CONTINUE;
                }

                @Override
                public java.nio.file.FileVisitResult visitFileFailed(Path f, IOException e) {
                    if (e instanceof java.nio.file.NoSuchFileException) {
                        // Gone: nothing to hide there. A child can't move a hidden file's folders (D-247), so this
                        // isn't one.
                        return java.nio.file.FileVisitResult.CONTINUE;
                    }
                    // Spec 210 (D-247, W-3): what the walk can't read is hidden whole, so a child that makes a folder
                    // unreadable
                    // while another run lists the workspace can't keep a deny-listed file in it out of the list.
                    Path folder = Files.isDirectory(f, java.nio.file.LinkOption.NOFOLLOW_LINKS) ? f : f.getParent();
                    if (f.equals(folder) && buildFolder(f) && !denied(f)) {
                        // Spec 213 (D-249): an unreadable build folder holds nothing to hide either.
                        return java.nio.file.FileVisitResult.CONTINUE;
                    }
                    if (folder == null || folder.equals(ws) || !folder.startsWith(ws)) {
                        throw new OperationException(
                                "cannot list " + ws + " for its deny-listed files (" + e.getMessage() + "), and the OS"
                                        + " sandbox can't hide the workspace itself, so nothing runs. A running process may be"
                                        + " changing the folder's permissions: check your background processes (/processes) and stop it, or"
                                        + " make it readable again");
                    }
                    if (!out.contains(folder)) {
                        out.add(folder);
                    }
                    if (out.size() + kept.size() > MAX_HIDDEN_FILES) {
                        throw new OperationException("the workspace has more than " + MAX_HIDDEN_FILES
                                + " files on the deny list (files.deny and"
                                + " the built-in globs such as *.pem) or folders it can't read; the OS sandbox can't hide them all, so nothing"
                                + " runs. Narrow files.deny, or move them out of the workspace");
                    }
                    return java.nio.file.FileVisitResult.CONTINUE;
                }

                private boolean denied(Path x) {
                    return p.deny().deniedEntry(ws.relativize(x));
                }

                /** Spec 213 (D-249): a folder inside the workspace named exactly as a build folder, as listed. */
                private boolean buildFolder(Path dir) {
                    return !dir.equals(ws)
                            && dir.startsWith(ws)
                            && DenyList.BUILD_FOLDERS.contains(String.valueOf(dir.getFileName()));
                }

                private boolean isKept(Path x) {
                    return readable.denied(ws.relativize(x).toString().replace('\\', '/'));
                }

                private void add(Path x, boolean link) {
                    // A link is hidden where it leads, as the child would open it; one that leads nowhere has nothing
                    // to hide.
                    // Spec 210 (W-3): anything else is kept even when it can't be checked again, since a child may have
                    // just made
                    // its folder unreadable.
                    Path real = realOrAbsolute(x);
                    if (link && !Files.exists(real)
                            || !real.equals(x)
                                    && real.startsWith(TMP)
                                    && !real.startsWith(ws)
                                    && !real.startsWith(p.tmp())) {
                        return;
                    }
                    // Review S1 of PR #308: only a file the workspace really holds, through no link below it, is read
                    // back; a
                    // link (committed or made by a build) stays hidden where it leads, so its target never gets a bind.
                    boolean back = isKept(x) && real.equals(x) && linkFreeBelow(x, ws);
                    (back ? kept : out).add(real);
                    if (out.size() + kept.size() > MAX_HIDDEN_FILES) {
                        throw new OperationException("the workspace has more than " + MAX_HIDDEN_FILES
                                + " files on the deny list (files.deny and the"
                                + " built-in globs such as *.pem); the OS sandbox can't hide them all, so nothing runs. Narrow files.deny, or"
                                + " move them out of the workspace");
                    }
                }
            });
        } catch (IOException e) {
            throw new UncheckedIOException("cannot list " + ws + " for its deny-listed files: " + e.getMessage(), e);
        }
        return out;
    }

    /** Seatbelt matches resolved paths: each path, and where it leads when that differs. */
    private static List<Path> seatbeltPaths(List<Path> paths) {
        java.util.LinkedHashSet<Path> out = new java.util.LinkedHashSet<>();
        for (Path x : paths) {
            out.add(x);
            out.add(realOrAbsolute(x));
        }
        return List.copyOf(out);
    }

    static String seatbeltProfile(Policy p) {
        return seatbeltProfile(p, Grants.NONE, null);
    }

    static String seatbeltProfile(Policy p, Grants g, ProxyRoute route) {
        return seatbeltProfile(p, g, route, g.userTemp() ? userTemp(p) : java.util.Optional.empty());
    }

    static String seatbeltProfile(Policy p, Grants g, ProxyRoute route, java.util.Optional<Path> userTemp) {
        return seatbeltProfile(p, g, route, userTemp, false);
    }

    /**
     * Spec 153: whether a child with {@link Grants#noWorkspace} can't even read the workspace. It can unless nothing it
     * needs lies inside: its working folder, an absolute path among its arguments (the executable, the weights), the
     * session's temp folder or a writable folder. Otherwise the workspace stays readable, and still not writable.
     */
    static boolean hidesWorkspace(Policy p, Grants g, List<String> argv, Path cwd) {
        if (!g.noWorkspace()) {
            return false;
        }
        Path ws = p.workspace();
        List<Path> needed = new ArrayList<>(List.of(cwd, p.tmp()));
        needed.addAll(g.writable());
        for (String a : argv) {
            if (a.startsWith("/")) {
                needed.add(Path.of(a));
            }
        }
        for (Path n : needed) {
            Path abs = n.toAbsolutePath().normalize();
            if (abs.startsWith(ws) || realOrAbsolute(n).startsWith(ws)) {
                return false;
            }
        }
        return true;
    }

    static String seatbeltProfile(
            Policy p, Grants g, ProxyRoute route, java.util.Optional<Path> userTemp, boolean hideWorkspace) {
        StringBuilder sb = new StringBuilder("""
                (version 1)
                (deny default)
                (allow process-fork)
                (allow process-exec)
                (allow signal (target same-sandbox))
                (allow sysctl-read)
                (allow ipc-posix-shm-read-data)
                (allow file-read*)
                """);
        // Spec 194, D-226: Mach lookups of the services the tools need, never a user service that would act for the
        // child.
        sb.append(MachServices.rule());
        // Spec 184, D-220: the keychain's services stay denied after the list, should it ever grow; the last matching
        // rule wins.
        sb.append("""
                (deny mach-lookup (global-name "com.apple.SecurityServer") (global-name "com.apple.securityd") \
                (global-name "com.apple.securityd.systemkeychain") (global-name "com.apple.securityd.xpc") \
                (global-name "com.apple.securityd.general") (global-name "com.apple.securityd.ckks") \
                (global-name "com.apple.securityd.sos") (global-name "com.apple.securityd.aps") \
                (global-name "com.apple.security.octagon") (global-name "com.apple.security.kcsharing") \
                (global-name "com.apple.security.escrow-update") (global-name "com.apple.security.KeychainStasher") \
                (global-name "com.apple.security.cloudkeychainproxy3") (global-name "com.apple.keychainsharingmessagingd") \
                (global-name "com.apple.security.agent") (global-name "com.apple.security.agent.login") \
                (global-name "com.apple.ctkd.token-client") (global-name "com.apple.ctkd.slot-client"))
                """);
        Hidden hidden = hidden(p, g, hideWorkspace);
        List<Path> named = seatbeltPaths(hidden.paths());
        if (!named.isEmpty() || hideWorkspace) {
            sb.append("(deny file-read*");
            for (Path h : named) {
                sb.append(" (subpath ").append(quote(h)).append(')');
            }
            if (hideWorkspace) {
                sb.append(" (subpath ").append(quote(p.workspace())).append(')');
            }
            sb.append(")\n");
        }
        if (!hidden.back().isEmpty()) {
            // Spec 177: what the user's own tool file gives back, read-only; the last matching rule wins.
            sb.append("(allow file-read*");
            for (Path b : seatbeltPaths(hidden.back())) {
                sb.append(" (subpath ").append(quote(b)).append(')');
            }
            sb.append(")\n");
        }
        // Spec 153: a child without the workspace (the model helper) writes only its temp and its own folders.
        sb.append("(allow file-write*");
        if (!g.noWorkspace()) {
            sb.append(" (subpath ").append(quote(p.workspace())).append(')');
        }
        sb.append(" (subpath ").append(quote(p.tmp())).append(')');
        for (Path w : g.writable()) {
            sb.append(" (subpath ").append(quote(w)).append(')');
        }
        userTemp.ifPresent(t -> sb.append(" (subpath ").append(quote(t)).append(')'));
        sb.append(" (literal \"/dev/null\") (literal \"/dev/tty\") (regex #\"^/dev/fd/\"))\n");
        // Spec 212: as written and where a link leads (a dotfile manager's ~/.jharness when the workspace is the home).
        sb.append("(deny file-write*");
        for (Path j : seatbeltPaths(List.of(p.workspace().resolve(".jharness")))) {
            sb.append(" (subpath ").append(quote(j)).append(')');
        }
        sb.append(")\n");
        {
            // Review N1 of PR #336: the folders the run may write can't be renamed themselves either, or a child could
            // move
            // the workspace (or a grant) to a new path, read its hidden files there and write into its .jharness, as
            // Linux
            // already refuses (EBUSY). Files inside them are still created, written and moved. Only the rename and
            // removal
            // (file-write-unlink): a deny of file-write* would make access(W_OK) on them fail, and Gradle refuses a
            // project
            // folder it thinks it can't write.
            List<Path> roots = new ArrayList<>();
            if (!g.noWorkspace()) {
                roots.add(p.workspace());
            }
            roots.add(p.tmp());
            roots.addAll(g.writable());
            userTemp.ifPresent(roots::add);
            sb.append("(deny file-write-unlink");
            for (Path r : seatbeltPaths(roots)) {
                sb.append(" (literal ").append(quote(r)).append(')');
            }
            sb.append(")\n");
        }
        {
            // Review R1 of PR #343 (spec 212): a link on the way to a JHarness folder, in a folder the run may write (a
            // dotfile manager's ~/.jharness with the workspace at the home or above it), can't be removed or renamed,
            // so no
            // child puts a folder of its own in its place. By the path given and with its folder resolved (Seatbelt
            // matches
            // the link itself, under its folder's real path).
            List<Path> roots = new ArrayList<>(g.writable());
            if (!g.noWorkspace()) {
                roots.add(p.workspace());
            }
            roots.add(p.tmp());
            userTemp.ifPresent(roots::add);
            List<Path> links = replaceableLinks(p, roots);
            if (!links.isEmpty()) {
                java.util.LinkedHashSet<Path> linked = new java.util.LinkedHashSet<>();
                for (Path l : links) {
                    linked.add(l);
                    Path up = l.getParent();
                    Path name = l.getFileName();
                    if (up != null && name != null) {
                        linked.add(realOrAbsolute(up).resolve(name));
                    }
                }
                sb.append("(deny file-write-unlink");
                for (Path l : linked) {
                    sb.append(" (literal ").append(quote(l)).append(')');
                }
                sb.append(")\n");
            }
        }
        if (!hidden.pins().isEmpty()) {
            // Spec 210 (D-247, W-4): Seatbelt decides by the path an access names, so a child that renamed a hidden
            // file's
            // folder would read the file under its new path. The folders on the way can't be renamed, removed or
            // chmod-ed
            // (file-write-unlink, file-write-mode); files inside them still can, and access(W_OK) still says writable.
            sb.append("(deny file-write-unlink file-write-mode");
            for (Path d : seatbeltPaths(hidden.pins())) {
                sb.append(" (literal ").append(quote(d)).append(')');
            }
            sb.append(")\n");
        }
        if (!hidden.paths().isEmpty()) {
            // Review F2 of PR #336: clonefile(2) of a folder copies everything below it under a new path, which no rule
            // above
            // names. No hidden path, and no folder above one (the pins, the workspace, a grant, the home, up to /), is
            // cloned.
            java.util.LinkedHashSet<Path> above = new java.util.LinkedHashSet<>();
            for (Path h : hidden.paths()) {
                for (Path d = h.toAbsolutePath().normalize().getParent(); d != null; d = d.getParent()) {
                    above.add(d);
                }
            }
            sb.append("(deny file-clone");
            for (Path h : named) {
                sb.append(" (subpath ").append(quote(h)).append(')');
            }
            for (Path d : seatbeltPaths(List.copyOf(above))) {
                sb.append(" (literal ").append(quote(d)).append(')');
            }
            sb.append(")\n");
        }
        List<Path> unwritable = new ArrayList<>(named);
        unwritable.addAll(seatbeltPaths(hidden.readOnly()));
        if (!unwritable.isEmpty()) {
            // Spec 177: a hidden path, or a deny-listed file read back, is never written, even inside a writable
            // folder, as on
            // Linux, where it is a read-only bind.
            sb.append("(deny file-write*");
            for (Path h : unwritable) {
                sb.append(" (subpath ").append(quote(h)).append(')');
            }
            sb.append(")\n");
        }
        sb.append("(allow file-ioctl (literal \"/dev/null\"))\n");
        if (g.network()) {
            // The only network rule: the proxy's port on loopback (D-049). Everything else stays denied.
            sb.append("(allow network-outbound (remote ip \"localhost:")
                    .append(route.port())
                    .append("\"))\n");
        }
        if (route != null) {
            // Each caller's proxy settings hold its own credentials: a run reads only its caller's folder. Seatbelt
            // matches
            // the resolved path (/private/var/... for /var/...), so the rules name both it and the path as given. The
            // deny
            // comes after the broad allow of reads, and this caller's allow after the deny: the last matching rule
            // wins.
            Path callers = route.callersDir();
            try {
                Files.createDirectories(callers);
            } catch (IOException e) {
                throw new java.io.UncheckedIOException("cannot create " + callers, e);
            }
            Path realCallers = realOrAbsolute(callers);
            sb.append("(deny file-read* file-write* (subpath ")
                    .append(quote(realCallers))
                    .append(')');
            if (!realCallers.equals(callers.toAbsolutePath().normalize())) {
                sb.append(" (subpath ")
                        .append(quote(callers.toAbsolutePath().normalize()))
                        .append(')');
            }
            sb.append(")\n");
            if (g.network()) {
                Path mine = realCallers.resolve(route.callerDir().getFileName());
                sb.append("(allow file-read* (subpath ").append(quote(mine)).append(')');
                if (!realCallers.equals(callers.toAbsolutePath().normalize())) {
                    sb.append(" (subpath ")
                            .append(quote(route.callerDir().toAbsolutePath().normalize()))
                            .append(')');
                }
                sb.append(")\n");
            }
        }
        if (g.serves() != 0) {
            // Spec 093, D-126: the server may listen on its one port and accept connections there. Seatbelt can't tell
            // a
            // loopback address from all addresses, so a server listening on all of them is reachable from the network
            // too.
            sb.append("(allow network-bind (local ip \"localhost:")
                    .append(g.serves())
                    .append("\"))\n");
            sb.append("(allow network-inbound (local ip \"localhost:")
                    .append(g.serves())
                    .append("\"))\n");
        }
        if (g.semaphores()) {
            // Spec 075: the model helper's native image opens a named semaphore for its signal dispatcher (macOS has no
            // unnamed ones). Nothing else: no network, no extra files.
            sb.append("(allow ipc-posix-sem)\n");
        }
        if (g.loopback()) {
            // D-050, Article V exception for Gradle: its client and daemon talk over loopback TCP and it
            // uses loopback UDP for lock contention. Seatbelt can't limit this to Gradle's own sockets,
            // so the build can reach any local service; outside hosts stay blocked.
            sb.append("(allow network-bind (local ip \"localhost:*\"))\n");
            sb.append("(allow network-inbound (local ip \"localhost:*\"))\n");
            sb.append("(allow network-outbound (remote ip \"localhost:*\"))\n");
        }
        // Spec 184 (D-220, F-07): the real user's keychain files, after every allow of reads and writes so no grant
        // reopens
        // them; with the Mach denies above a child can't reach a keychain item. trustd stays open, so TLS trust still
        // works;
        // the system keychain goes with securityd.
        sb.append("(deny file-read* file-write*");
        for (Path k : seatbeltPaths(List.of(keychains()))) {
            sb.append(" (subpath ").append(quote(k)).append(')');
        }
        sb.append(")\n");
        return sb.toString();
    }

    /**
     * Spec 184 (D-220): output that may come from a keychain read, matched loosely on purpose. Libraries word a refused
     * read in many ways (Python's keyring: "Can't get password from keychain: (-50, ...)", git-credential-osxkeychain:
     * "failed to get: -50", @napi-rs/keyring: "A default keychain could not be found", keytar: "An unknown error occurred."),
     * so exact texts keep missing
     * some. The hint it adds is conditional, so a false match costs a sentence.
     */
    static final java.util.regex.Pattern KEYCHAIN_MENTIONED = java.util.regex.Pattern.compile(
            "keychain|keyring|An unknown error occurred\\.|\\bSecKeychain|\\bSecItem|\\berrSec|failed to get|OSStatus|(?<![\\w.-])-(?:50|25291|25300|25308|34018)\\b",
            java.util.regex.Pattern.CASE_INSENSITIVE);

    /** Spec 184 (D-220): whether a failed child's output may be a keychain read the Seatbelt profile refused. */
    public static boolean keychainMentioned(Mechanism m, String output) {
        return m == Mechanism.SEATBELT
                && output != null
                && KEYCHAIN_MENTIONED.matcher(output).find();
    }

    /** The real user's keychain folder: {@code user.home}, not the session's home, as securityd serves the OS user. */
    static Path keychains() {
        return Path.of(System.getProperty("user.home"), "Library", "Keychains")
                .toAbsolutePath()
                .normalize();
    }

    static String quote(Path p) {
        return "\"" + p.toString().replace("\\", "\\\\").replace("\"", "\\\"") + "\"";
    }

    static List<String> bubblewrapArgs(Policy p, Path cwd) {
        return bubblewrapArgs(p, cwd, Grants.NONE, null);
    }

    /** {@code --unshare-all} keeps a private network namespace even with network: only the bridge's socket leads out. */
    static List<String> bubblewrapArgs(Policy p, Path cwd, Grants g, ProxyRoute route) {
        return bubblewrapArgs(p, cwd, g, route, List.of());
    }

    static final Path TMP = Path.of("/tmp");

    private static Path empty;

    /**
     * Spec 186 (D-222; review C5 of PR #303): the empty, read-only regular file bound over each hidden file on Linux. A
     * session's lives in JHarness's own folder ({@code ~/.jharness/sandbox/empty}), which every child sees as an empty
     * folder and none gets writable, so no child can ever change it or watch for a new one; when it is gone, filled, made
     * writable or linked elsewhere it is made again there, in one rename. A policy that isn't a session's gets the
     * fallback below.
     */
    static Path emptyFile(Policy p) {
        return p.state() == null ? emptyFile() : emptyFile(p.state());
    }

    static synchronized Path emptyFile(Path state) {
        Path dir = state.resolve("sandbox");
        Path f = dir.resolve("empty");
        try {
            Files.createDirectories(dir);
            Files.setPosixFilePermissions(dir, PosixFilePermissions.fromString("rwx------"));
            if (!sound(f)) {
                Path made = Files.createTempFile(
                        dir,
                        "empty-",
                        ".new",
                        PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("r--------")));
                Files.move(made, f, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
            }
            return f;
        } catch (IOException e) {
            throw new UncheckedIOException("cannot make the empty file that stands in for hidden files in " + dir, e);
        }
    }

    /**
     * The fallback stand-in, for a policy that isn't a session's: made once, in a folder only this user can open under the
     * host's temp folder, before any child of this process runs. It is never made again there, where a running child with
     * that folder writable could find the new one and fill it before a later run binds it: when it is gone or changed (a
     * temp cleaner removed it), runs are refused.
     */
    static synchronized Path emptyFile() {
        try {
            if (empty == null) {
                Path dir = Files.createTempDirectory(
                        "jharness-empty-",
                        PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rwx------")));
                Path f = Files.createFile(
                        dir.resolve("empty"),
                        PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("r--------")));
                dir.toFile().deleteOnExit();
                f.toFile().deleteOnExit();
                empty = f;
            }
        } catch (IOException e) {
            throw new UncheckedIOException("cannot make the empty file that stands in for hidden files", e);
        }
        if (!sound(empty)) {
            throw new IllegalStateException("the empty file that stands in for hidden files (" + empty
                    + ") is gone or changed; no process runs");
        }
        return empty;
    }

    /** An empty regular file, not a link, with no write bit and no other name. */
    static boolean sound(Path f) {
        try {
            var attrs = Files.readAttributes(
                    f, java.nio.file.attribute.PosixFileAttributes.class, java.nio.file.LinkOption.NOFOLLOW_LINKS);
            Object links = Files.getAttribute(f, "unix:nlink", java.nio.file.LinkOption.NOFOLLOW_LINKS);
            return attrs.isRegularFile()
                    && attrs.size() == 0
                    && Integer.valueOf(1).equals(links)
                    && java.util.Collections.disjoint(
                            attrs.permissions(),
                            java.util.EnumSet.of(
                                    java.nio.file.attribute.PosixFilePermission.OWNER_WRITE,
                                    java.nio.file.attribute.PosixFilePermission.GROUP_WRITE,
                                    java.nio.file.attribute.PosixFilePermission.OTHERS_WRITE));
        } catch (IOException | UnsupportedOperationException e) {
            return false;
        }
    }

    /** Spec 194: what bubblewrap replaces with its own, so a host socket under them is out of a child's sight. */
    static final List<Path> REPLACED = List.of(Path.of("/dev"), Path.of("/proc"), Path.of("/sys"));

    /**
     * What the private /tmp would hide from a run that the host itself named (spec 101): the folder of the program it
     * starts, and existing paths its arguments name, such as a folder {@code rg} searches. They are bound read-only, as
     * every read outside the hidden folders was before; writes there stay refused.
     */
    static List<Path> namedUnderTmp(List<String> argv) {
        return namedUnder(argv, List.of());
    }

    /**
     * {@link #namedUnderTmp}, also under the runtime folders every child sees empty (spec 194): a program or a path a run
     * names there is bound back read-only. A socket named there is not: binding one back would make it connectable.
     */
    static List<Path> namedUnder(List<String> argv, List<Path> emptied) {
        return namedUnder(argv, emptied, List.of());
    }

    /**
     * As above, but never for the entries in {@code confined} (review R1 of PR #308): a value a project's tool file or the
     * model chose gets no bind back, so it can't bring {@code /tmp/krb5cc_UID} or a file in {@code /run/user/UID} into a run
     * of project code. Only what the host or the user named is bound back.
     */
    static List<Path> namedUnder(List<String> argv, List<Path> emptied, List<String> confined) {
        List<Path> roots = new ArrayList<>(List.of(TMP));
        roots.addAll(emptied);
        java.util.TreeSet<Path> out = new java.util.TreeSet<>();
        for (int i = 0; i < argv.size(); i++) {
            String a = argv.get(i);
            if (!a.startsWith("/") || confined.contains(a)) {
                continue;
            }
            Path p;
            try {
                p = Path.of(a);
            } catch (java.nio.file.InvalidPathException e) {
                continue;
            }
            if (!Files.exists(p) || HostSockets.isSocket(p)) {
                continue;
            }
            // Both the path as given, which may pass through a link under /tmp, and where it really is.
            for (Path q : List.of(p.toAbsolutePath().normalize(), realOrAbsolute(p))) {
                Path named = i == 0 ? q.getParent() : q;
                if (named != null && roots.stream().anyMatch(r -> named.startsWith(r) && !named.equals(r))) {
                    out.add(named);
                }
            }
        }
        return List.copyOf(out);
    }

    /** A writable folder given through a link under /tmp is also bound where it was given, or that path leads nowhere. */
    static List<Path> writableAsGiven(List<Path> writable) {
        List<Path> out = new ArrayList<>();
        for (Path w : writable) {
            Path given = w.toAbsolutePath().normalize();
            Path real = realOrAbsolute(w);
            out.add(real);
            if (!given.equals(real) && given.startsWith(TMP) && Files.isDirectory(w)) {
                out.add(given);
            }
        }
        return out;
    }

    /** Spec 194: what a bubblewrap child sees empty or not at all. */
    private static List<Path> emptied(Policy p, HostSockets sockets, Hidden hidden, boolean hideWorkspace) {
        List<Path> out = new ArrayList<>(REPLACED);
        out.add(TMP);
        out.addAll(sockets.folders());
        for (Path h : hidden.paths()) {
            if (Files.isDirectory(h)) {
                out.add(h);
            }
        }
        if (hideWorkspace) {
            out.add(p.workspace());
        }
        return out;
    }

    /** Spec 194: what {@link #bubblewrapArgs} binds again inside those. */
    private static List<Path> boundBack(
            Policy p,
            Grants g,
            ProxyRoute route,
            List<Path> named,
            boolean hideWorkspace,
            HostSockets sockets,
            Hidden hidden) {
        List<Path> out = new ArrayList<>(named);
        if (!hideWorkspace) {
            out.add(p.workspace());
        }
        out.add(p.tmp());
        out.addAll(g.writable());
        if (g.network()) {
            out.add(route.socket().getParent());
        }
        if (g.serves() != 0) {
            out.add(g.serveSocket().getParent());
        }
        out.addAll(sockets.kept());
        out.addAll(hidden.back());
        out.addAll(hidden.readOnly());
        return out;
    }

    static List<String> bubblewrapArgs(Policy p, Path cwd, Grants g, ProxyRoute route, List<Path> named) {
        return bubblewrapArgs(p, cwd, g, route, named, false);
    }

    static List<String> bubblewrapArgs(
            Policy p, Path cwd, Grants g, ProxyRoute route, List<Path> named, boolean hideWorkspace) {
        return bubblewrapArgs(p, cwd, g, route, named, hideWorkspace, HostSockets.ofThisHost());
    }

    static List<String> bubblewrapArgs(
            Policy p,
            Path cwd,
            Grants g,
            ProxyRoute route,
            List<Path> named,
            boolean hideWorkspace,
            HostSockets sockets) {
        return bubblewrapArgs(
                p,
                cwd,
                g,
                route,
                named,
                hideWorkspace,
                sockets,
                allowlist(p, g, List.of(), Map.of(), sockets.folders()));
    }

    static List<String> bubblewrapArgs(
            Policy p,
            Path cwd,
            Grants g,
            ProxyRoute route,
            List<Path> named,
            boolean hideWorkspace,
            HostSockets sockets,
            RootAllowlist root) {
        return bubblewrapArgs(p, cwd, g, route, named, hideWorkspace, sockets, root, null);
    }

    /** A read-only bind of {@code path} at the same place: by descriptor when {@code fds} is given (spec 201). */
    private static List<String> readOnly(Path path, ReadsDescriptors fds) {
        return fds == null ? List.of("--ro-bind", path.toString(), path.toString()) : fds.bind(path, path);
    }

    /**
     * @param fds when given (spec 201), the paths read back are bound by descriptors opened into it; null binds them by path
     */
    static List<String> bubblewrapArgs(
            Policy p,
            Path cwd,
            Grants g,
            ProxyRoute route,
            List<Path> named,
            boolean hideWorkspace,
            HostSockets sockets,
            RootAllowlist root,
            ReadsDescriptors fds) {
        String ws = p.workspace().toString();
        String jh = p.workspace().resolve(".jharness").toString();
        {
            // Review R1 of PR #343 (spec 212): fail closed on a JHarness folder reached through a link the run could
            // replace.
            List<Path> writable = new ArrayList<>(g.writable());
            writable.add(p.tmp());
            if (!hideWorkspace && !g.noWorkspace()) {
                writable.add(p.workspace());
            }
            if (g.serves() != 0) {
                writable.add(g.serveSocket().getParent());
            }
            List<Path> links = replaceableLinks(p, writable);
            if (!links.isEmpty()) {
                Path l = links.getFirst();
                throw new OperationException(
                        l + " is a link (to " + realOrAbsolute(l) + ") in a folder processes may write, so a"
                                + " process could replace it with a folder of its own that JHarness would read as your settings; JHarness"
                                + " runs no processes here. Make it a real folder (move what it leads to into its place), or start"
                                + " JHarness in a folder that doesn't hold it");
            }
            java.util.Optional<Path> missing = makeableJharnessFolder(p, writable);
            if (missing.isPresent()) {
                throw new OperationException(
                        missing.get() + " doesn't exist and would be made in a folder processes may write, so"
                                + " a process could make it with settings JHarness would read as yours; JHarness runs no processes"
                                + " here. Start JHarness once without --home (it makes the folder), or start it in a folder that"
                                + " doesn't hold it");
            }
        }
        // Spec 101, D-134: a private, empty /tmp first, so tools that ignore TMPDIR (native-image) can write there and
        // no
        // child sees the host's /tmp; the binds after it put the workspace and the session's folders back in place.
        // Spec 197, D-227: bubblewrap's own empty root, holding only the allowlist, in place of a read-only view of /.
        List<String> a =
                new ArrayList<>(List.of(BWRAP.toString(), "--die-with-parent", "--new-session", "--unshare-all"));
        // Review F2: where bubblewrap can't take descriptors, processes.readable alone is bound by path; a tool's reads
        // never is.
        java.util.function.Predicate<Path> byDescriptor = f -> fds != null
                && root.readable().contains(f)
                && (root.reads().contains(f) || descriptorBindsUnsupported().isEmpty());
        a.addAll(root.args(
                userHome(),
                f -> byDescriptor.test(f) ? fds.bind(f, f) : List.of("--ro-bind", f.toString(), f.toString())));
        a.addAll(List.of("--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp"));
        // Spec 194, D-226: the folders where services keep their sockets are empty too (a read-only bind doesn't stop a
        // connect), with the few things builds read there put back; before the binds below, which may lie inside them.
        a.addAll(sockets.emptyFolders());
        for (Path c : socketFolderCovers(root, p.readable(), SOCKET_FOLDERS)) {
            a.addAll(List.of("--tmpfs", c.toString()));
        }
        for (Path n : named) {
            // Before the workspace's bind, so a path inside the workspace leaves it writable.
            a.addAll(List.of("--ro-bind", n.toString(), n.toString()));
        }
        if (hideWorkspace) {
            // Spec 153: an empty folder in its place, so the child (the model helper) can't read the project either.
            a.addAll(List.of("--tmpfs", ws, "--remount-ro", ws));
        } else if (g.noWorkspace()) {
            // Something it needs is inside: read-only, bound again because a workspace under /tmp would be gone.
            a.addAll(List.of("--ro-bind", ws, ws));
        } else {
            a.addAll(List.of("--bind", ws, ws, "--ro-bind", jh, jh));
        }
        a.addAll(List.of("--bind", p.tmp().toString(), p.tmp().toString()));
        for (Path w : g.writable()) {
            a.addAll(List.of("--bind", w.toString(), w.toString()));
        }
        if (g.network()) {
            // The socket's folder, read-only, and the socket itself connectable. Each caller's Maven proxy settings
            // (D-049)
            // hold its own credentials: the callers' folder is replaced by an empty one, and only this caller's put
            // back.
            String net = route.socket().getParent().toString();
            a.addAll(List.of(
                    "--ro-bind",
                    net,
                    net,
                    "--bind",
                    route.socket().toString(),
                    route.socket().toString()));
            try {
                Files.createDirectories(route.callersDir());
            } catch (java.io.IOException e) {
                throw new java.io.UncheckedIOException("cannot create " + route.callersDir(), e);
            }
            a.addAll(List.of("--tmpfs", route.callersDir().toString()));
            if (Files.isDirectory(route.callerDir())) {
                a.addAll(List.of(
                        "--ro-bind",
                        route.callerDir().toString(),
                        route.callerDir().toString()));
            }
        }
        if (g.serves() != 0) {
            // Spec 093: the folder where the bridge listens for the host's connections, private to this run.
            String dir = g.serveSocket().getParent().toString();
            a.addAll(List.of("--bind", dir, dir));
        }
        Hidden hidden = hidden(p, g, hideWorkspace);
        {
            // Spec 186 (reviews R1, B2 and C5 of PR #303): a session's stand-in is in ~/.jharness, which no child gets
            // writable; a policy that isn't a session's has it under the host's temp folder, made once before any child
            // and never again. Either way a folder bound writable above may hold the stand-in's (a workspace or a grant
            // at
            // the host's /tmp, a grant of ~/.jharness); it is then an empty folder here, whether or not this run hides
            // a
            // file itself, so the run can't change the file other runs bind over their hidden files. The binds below
            // still
            // take the host's file: bubblewrap reads a bind's source outside the sandbox.
            Path standIn = realOrAbsolute(emptyFile(p).getParent());
            List<Path> writable = new ArrayList<>(g.writable());
            writable.add(p.tmp());
            if (!hideWorkspace && !g.noWorkspace()) {
                writable.add(p.workspace());
            }
            if (g.serves() != 0) {
                writable.add(g.serveSocket().getParent());
            }
            if (writable.stream().anyMatch(w -> standIn.startsWith(realOrAbsolute(w)))) {
                a.addAll(List.of("--tmpfs", standIn.toString()));
            }
        }
        List<Path> inRoot = new ArrayList<>(root.folders());
        inRoot.addAll(boundBack(p, g, route, named, hideWorkspace, sockets, hidden));
        // Spec 212 (D-248): JHarness's own folders hidden here, made read-only once every bind inside them is made.
        List<Path> ownFolders = new ArrayList<>();
        for (Path d : hidden.pins()) {
            // Spec 210 (D-247, F-15): each folder on the way to a hidden path is a mount point in this child, which the
            // kernel
            // won't let it rename or remove, so it can't move a hidden file out of sight or plant a link where another
            // run's
            // hide mount is about to land. Writable as before; parents first.
            if (Files.isDirectory(d, java.nio.file.LinkOption.NOFOLLOW_LINKS)) {
                a.addAll(List.of("--bind", d.toString(), d.toString()));
            }
        }
        for (Path h : hidden.paths()) {
            // Spec 197: a hidden path the root doesn't hold, nor anything inside it, is out of sight already.
            if (!HostSockets.underAny(h, inRoot) && inRoot.stream().noneMatch(b -> b.startsWith(h))) {
                continue;
            }
            if (underReplaced(h) || underReplaced(realOrAbsolute(h))) {
                // Spec 186 (review C4 of PR #303): bubblewrap's own /dev, /proc and /sys have no such path to bind
                // over,
                // and the child doesn't see the host's there anyway.
                continue;
            }
            if (Files.isDirectory(h)) {
                a.addAll(List.of("--tmpfs", h.toString()));
                if (jharnessFolder(p, h)) {
                    ownFolders.add(h);
                }
            } else if (Files.exists(h)) {
                // Spec 186 (D-222): an empty regular file, so the file reads as empty. /dev/null on a bind mount, which
                // bubblewrap makes nodev, refused every read (EACCES), and tools that read the file at start failed.
                a.addAll(List.of("--ro-bind", emptyFile(p).toString(), h.toString()));
            } else if (Files.notExists(h)) {
                // Gone: nothing to hide. No child can move it away (D-247), so it isn't elsewhere under another name.
                continue;
            } else if (hidden.pins().contains(h.getParent())) {
                // Spec 210 (W-3): it can't be looked at now, because a child made its folder unreadable since the walk:
                // the
                // folder is hidden whole.
                a.addAll(List.of("--tmpfs", h.getParent().toString()));
            } else if (hidden.inWritable(h)) {
                // Review F1 of PR #336: directly in a folder the run may write, whose mode a child can flip; it must
                // not go
                // unhidden, so the run is refused.
                throw new OperationException(
                        "cannot hide " + h + " from this run: it can't be looked at now (its folder was made"
                                + " unreadable), so nothing runs. A running process may be changing the folder's permissions: check your"
                                + " background processes (/processes) and stop it, or"
                                + " make the folder readable again");
            }
        }
        for (Path b : hidden.back()) {
            // Spec 177: a path inside a hidden folder that the user's own tool file gives back, read-only.
            if (Files.exists(b)) {
                a.addAll(readOnly(b, fds));
            }
        }
        for (Path r : hidden.readOnly()) {
            // Spec 177: a deny-listed workspace file the tool reads back, bound again read-only over the writable
            // workspace.
            a.addAll(readOnly(r, fds));
        }
        // Spec 194, D-226: every socket bound outside the sandbox that this child would still see, the workspace
        // included,
        // becomes /dev/null; only the session's proxy socket stays connectable. Last, so no bind above puts one back.
        // Spec 197: only those in a folder the root holds; one outside it isn't there at all.
        for (Path c : sockets.covered(
                emptied(p, sockets, hidden, hideWorkspace),
                boundBack(p, g, route, named, hideWorkspace, sockets, hidden),
                route == null ? List.of() : List.of(route.socket()),
                root.folders())) {
            a.addAll(List.of("--ro-bind", "/dev/null", c.toString()));
        }
        for (Path o : ownFolders) {
            // Spec 212 (D-248): no child writes there, not even into its own empty copy, as with the workspace's
            // .jharness
            // when the workspace is the home; the start-up probe's write there must fail.
            a.addAll(List.of("--remount-ro", o.toString()));
        }
        // Spec 197: the root itself read-only, last, once every folder above has its place in it.
        a.addAll(List.of("--remount-ro", "/", "--chdir", cwd.toString()));
        return a;
    }
}
