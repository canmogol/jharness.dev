package dev.jharness.process;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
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
     * @param workspace the project folder; writable except {@code .jharness/}
     * @param tmp a private temp folder; writable, passed as {@code TMPDIR}
     * @param hidden folders and files children can't read
     */
    public record Policy(Path workspace, Path tmp, List<Path> hidden) {

        public Policy {
            hidden = List.copyOf(hidden);
        }

        /** The D-048 hidden list under {@code home}. */
        public static Policy forSession(Path workspace, Path tmp, Path home) {
            return new Policy(workspace, tmp, List.of(home.resolve(".jharness"), home.resolve(".ssh"), home.resolve(".aws"),
                    home.resolve(".gnupg"), home.resolve(".config").resolve("gcloud"), home.resolve(".netrc")));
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
    public record Grants(List<Path> writable, boolean network, boolean loopback, boolean semaphores, int serves, Path serveSocket,
            boolean userTemp, boolean noWorkspace) {

        public static final Grants NONE = new Grants(List.of(), false, false);

        public Grants(List<Path> writable, boolean network, boolean loopback, boolean semaphores, int serves, Path serveSocket,
                boolean userTemp) {
            this(writable, network, loopback, semaphores, serves, serveSocket, userTemp, false);
        }

        public Grants(List<Path> writable, boolean network, boolean loopback, boolean semaphores, int serves, Path serveSocket) {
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
            if (loopback && !network) {
                throw new IllegalArgumentException("loopback needs network");
            }
            if (serves != 0 && (serves < 1024 || serves > 65535)) {
                throw new IllegalArgumentException("serves must be a port from 1024 to 65535");
            }
        }

        /** The same grants, serving {@code port} through {@code socket}. */
        public Grants serving(int port, Path socket) {
            return new Grants(writable, network, loopback, semaphores, port, socket, userTemp, noWorkspace);
        }

        /** The same grants, without the workspace (spec 153). */
        public Grants withoutWorkspace() {
            return new Grants(writable, network, loopback, semaphores, serves, serveSocket, userTemp, true);
        }

        /** The same grants, with the user's temp folder writable on macOS (spec 101, D-134). */
        public Grants withUserTemp() {
            return new Grants(writable, network, loopback, semaphores, serves, serveSocket, true, noWorkspace);
        }

        public Grants(List<Path> writable, boolean network) {
            this(writable, network, false);
        }
    }

    public enum Mechanism { SEATBELT, BUBBLEWRAP, NONE;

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

    private ChildSandbox(Policy policy, Mechanism mechanism, String reason, ProxyRoute route, List<String> bridge,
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
            String exe = ProcessHandle.current().info().command()
                    .orElseThrow(() -> new IllegalStateException("cannot find this program's path"));
            return List.of(exe, ProxyBridge.FLAG);
        }
        return List.of(Path.of(System.getProperty("java.home"), "bin", "java").toString(), "-XX:-UsePerfData",
                "-XX:TieredStopAtLevel=1", "-cp", System.getProperty("java.class.path"), ProxyBridge.class.getName());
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
                return unavailable(real, m, "bubblewrap is not installed; install it (for example: sudo apt install bubblewrap)");
            }
            try {
                Files.createDirectories(real.workspace().resolve(".jharness"));
            } catch (IOException e) {
                return unavailable(real, m, "cannot create " + real.workspace().resolve(".jharness") + ": " + e.getMessage());
            }
        } else {
            return unavailable(real, Mechanism.NONE, "no OS sandbox for " + osName + "; JHarness runs no processes here");
        }
        ChildSandbox s = new ChildSandbox(real, m, null);
        ProcessRunner.Probe p = ProcessRunner.probe(s.wrap(List.of(TRUE.toString()), real.workspace()), real.workspace(), Duration.ofSeconds(15));
        if (p.exitCode() != 0) {
            String why = m.wire() + " did not start a process (exit " + p.exitCode() + "): " + clip(p.output());
            if (m == Mechanism.BUBBLEWRAP) {
                why += "; bubblewrap needs unprivileged user namespaces. On Ubuntu 24.04 allow them for bwrap only with an AppArmor"
                        + " profile (see the JHarness README), or for every program with: sudo sysctl kernel.apparmor_restrict_unprivileged_userns=0";
            }
            return unavailable(real, m, why);
        }
        // Spec 101: under bubblewrap the session's folder is inside the child's private /tmp, where a write succeeds and
        // vanishes; the workspace's read-only .jharness folder is the write it must refuse there.
        String probe = "jharness-probe-" + Long.toHexString(System.nanoTime());
        Path outside = m == Mechanism.BUBBLEWRAP ? real.workspace().resolve(".jharness").resolve(probe) : real.tmp().getParent().resolve(probe);
        ProcessRunner.Probe w = ProcessRunner.probe(s.wrap(List.of(TOUCH.toString(), outside.toString()), real.workspace()),
                real.workspace(), Duration.ofSeconds(15));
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
            return new Policy(p.workspace().toRealPath(), p.tmp().toRealPath(),
                    p.hidden().stream().map(ChildSandbox::realOrAbsolute).toList());
        } catch (IOException e) {
            throw new UncheckedIOException("sandbox folders must exist: " + e.getMessage(), e);
        }
    }

    /** The user's own temp folder, which {@code java.io.tmpdir} names on macOS (spec 101, D-134). */
    static java.util.Optional<Path> userTemp(Policy p) {
        String t = System.getProperty("java.io.tmpdir");
        return t == null || t.isBlank() ? java.util.Optional.empty()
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
        if (t.getParent() == null || realOrAbsolute(home).startsWith(t) || realOrAbsolute(workspace).startsWith(t)) {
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
        // The caller's route, taken once: the binds, the profile and the bridge all follow the caller on this thread, as
        // the run's environment and Maven settings do (security review of spec 128).
        ProxyRoute route = route();
        if (g.network() && route == null) {
            throw new OperationException("this run needs the network, but the session has no egress proxy");
        }
        Grants real = new Grants(g.writable().stream().map(ChildSandbox::realOrAbsolute).toList(), g.network(), g.loopback(), g.semaphores(),
                g.serves(), g.serveSocket(), g.userTemp(), g.noWorkspace());
        boolean hide = hidesWorkspace(policy, real, argv, cwd);
        List<String> out = new ArrayList<>();
        switch (mechanism) {
            case SEATBELT -> {
                out.add(SANDBOX_EXEC.toString());
                out.add("-p");
                out.add(seatbeltProfile(policy, real, route, real.userTemp() ? userTemp(policy) : java.util.Optional.empty(), hide));
                out.add("--");
            }
            case BUBBLEWRAP -> {
                Grants given = new Grants(writableAsGiven(g.writable()), real.network(), real.loopback(), real.semaphores(), real.serves(),
                        real.serveSocket(), real.userTemp(), real.noWorkspace());
                out.addAll(bubblewrapArgs(policy, cwd, given, route, namedUnderTmp(argv), hide));
                out.add("--");
                if (real.network() || real.serves() != 0) {
                    if (bridge.isEmpty()) {
                        throw new OperationException("this run needs the network, but there is no proxy bridge");
                    }
                    out.addAll(bridge);
                    out.addAll(real.network() ? List.of(route.socket().toString(), Integer.toString(route.port())) : List.of("-", "0"));
                    if (real.serves() != 0) {
                        out.addAll(List.of(ProxyBridge.SERVE, real.serveSocket().toString(), Integer.toString(real.serves())));
                    }
                    out.add("--");
                }
            }
            case NONE -> throw new OperationException(reason);
        }
        out.addAll(argv);
        return out;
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

    static String seatbeltProfile(Policy p, Grants g, ProxyRoute route, java.util.Optional<Path> userTemp, boolean hideWorkspace) {
        StringBuilder sb = new StringBuilder("""
                (version 1)
                (deny default)
                (allow process-fork)
                (allow process-exec)
                (allow signal (target same-sandbox))
                (allow sysctl-read)
                (allow mach-lookup)
                (allow ipc-posix-shm-read-data)
                (allow file-read*)
                """);
        if (!p.hidden().isEmpty() || hideWorkspace) {
            sb.append("(deny file-read*");
            for (Path h : p.hidden()) {
                sb.append(" (subpath ").append(quote(h)).append(')');
            }
            if (hideWorkspace) {
                sb.append(" (subpath ").append(quote(p.workspace())).append(')');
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
        sb.append("(deny file-write* (subpath ").append(quote(p.workspace().resolve(".jharness"))).append("))\n");
        sb.append("(allow file-ioctl (literal \"/dev/null\"))\n");
        if (g.network()) {
            // The only network rule: the proxy's port on loopback (D-049). Everything else stays denied.
            sb.append("(allow network-outbound (remote ip \"localhost:").append(route.port()).append("\"))\n");
        }
        if (route != null) {
            // Each caller's proxy settings hold its own credentials: a run reads only its caller's folder. Seatbelt matches
            // the resolved path (/private/var/... for /var/...), so the rules name both it and the path as given. The deny
            // comes after the broad allow of reads, and this caller's allow after the deny: the last matching rule wins.
            Path callers = route.callersDir();
            try {
                Files.createDirectories(callers);
            } catch (IOException e) {
                throw new java.io.UncheckedIOException("cannot create " + callers, e);
            }
            Path realCallers = realOrAbsolute(callers);
            sb.append("(deny file-read* file-write* (subpath ").append(quote(realCallers)).append(')');
            if (!realCallers.equals(callers.toAbsolutePath().normalize())) {
                sb.append(" (subpath ").append(quote(callers.toAbsolutePath().normalize())).append(')');
            }
            sb.append(")\n");
            if (g.network()) {
                Path mine = realCallers.resolve(route.callerDir().getFileName());
                sb.append("(allow file-read* (subpath ").append(quote(mine)).append(')');
                if (!realCallers.equals(callers.toAbsolutePath().normalize())) {
                    sb.append(" (subpath ").append(quote(route.callerDir().toAbsolutePath().normalize())).append(')');
                }
                sb.append(")\n");
            }
        }
        if (g.serves() != 0) {
            // Spec 093, D-126: the server may listen on its one port and accept connections there. Seatbelt can't tell a
            // loopback address from all addresses, so a server listening on all of them is reachable from the network too.
            sb.append("(allow network-bind (local ip \"localhost:").append(g.serves()).append("\"))\n");
            sb.append("(allow network-inbound (local ip \"localhost:").append(g.serves()).append("\"))\n");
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
        return sb.toString();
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

    /**
     * What the private /tmp would hide from a run that the host itself named (spec 101): the folder of the program it
     * starts, and existing paths its arguments name, such as a folder {@code rg} searches. They are bound read-only, as
     * every read outside the hidden folders was before; writes there stay refused.
     */
    static List<Path> namedUnderTmp(List<String> argv) {
        java.util.TreeSet<Path> out = new java.util.TreeSet<>();
        for (int i = 0; i < argv.size(); i++) {
            String a = argv.get(i);
            if (!a.startsWith("/")) {
                continue;
            }
            Path p;
            try {
                p = Path.of(a);
            } catch (java.nio.file.InvalidPathException e) {
                continue;
            }
            if (!Files.exists(p)) {
                continue;
            }
            // Both the path as given, which may pass through a link under /tmp, and where it really is.
            for (Path q : List.of(p.toAbsolutePath().normalize(), realOrAbsolute(p))) {
                Path named = i == 0 ? q.getParent() : q;
                if (named != null && named.startsWith(TMP) && !named.equals(TMP)) {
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

    static List<String> bubblewrapArgs(Policy p, Path cwd, Grants g, ProxyRoute route, List<Path> named) {
        return bubblewrapArgs(p, cwd, g, route, named, false);
    }

    static List<String> bubblewrapArgs(Policy p, Path cwd, Grants g, ProxyRoute route, List<Path> named, boolean hideWorkspace) {
        String ws = p.workspace().toString();
        String jh = p.workspace().resolve(".jharness").toString();
        // Spec 101, D-134: a private, empty /tmp first, so tools that ignore TMPDIR (native-image) can write there and no
        // child sees the host's /tmp; the binds after it put the workspace and the session's folders back in place.
        List<String> a = new ArrayList<>(List.of(BWRAP.toString(), "--die-with-parent", "--new-session", "--unshare-all",
                "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp"));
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
            // The socket's folder, read-only, and the socket itself connectable. Each caller's Maven proxy settings (D-049)
            // hold its own credentials: the callers' folder is replaced by an empty one, and only this caller's put back.
            String net = route.socket().getParent().toString();
            a.addAll(List.of("--ro-bind", net, net, "--bind", route.socket().toString(), route.socket().toString()));
            try {
                Files.createDirectories(route.callersDir());
            } catch (java.io.IOException e) {
                throw new java.io.UncheckedIOException("cannot create " + route.callersDir(), e);
            }
            a.addAll(List.of("--tmpfs", route.callersDir().toString()));
            if (Files.isDirectory(route.callerDir())) {
                a.addAll(List.of("--ro-bind", route.callerDir().toString(), route.callerDir().toString()));
            }
        }
        if (g.serves() != 0) {
            // Spec 093: the folder where the bridge listens for the host's connections, private to this run.
            String dir = g.serveSocket().getParent().toString();
            a.addAll(List.of("--bind", dir, dir));
        }
        for (Path h : p.hidden()) {
            if (Files.isDirectory(h)) {
                a.addAll(List.of("--tmpfs", h.toString()));
            } else if (Files.exists(h)) {
                a.addAll(List.of("--ro-bind", "/dev/null", h.toString()));
            }
        }
        a.addAll(List.of("--chdir", cwd.toString()));
        return a;
    }
}
