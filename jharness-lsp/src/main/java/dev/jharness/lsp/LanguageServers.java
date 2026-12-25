package dev.jharness.lsp;

import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.config.LanguageServerSettings;
import dev.jharness.events.Event;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import dev.jharness.process.ChildSandbox;
import dev.jharness.process.Executable;
import dev.jharness.process.Executables;
import dev.jharness.process.ProcessRunner;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.nio.file.FileSystems;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.PathMatcher;
import java.nio.file.attribute.PosixFilePermissions;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Duration;
import java.time.LocalTime;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.function.BooleanSupplier;
import java.util.function.Predicate;
import java.util.function.Supplier;
import java.util.regex.Pattern;

/**
 * Spec 166 (D-202): the session's language servers. It follows each agent's file changes; after a step that changed files a
 * server checks, it starts that server if it isn't running (lazily, on a session thread, so nothing waits for a slow start),
 * opens or changes and saves the files in it, waits a short while for its diagnostics, and returns their text for the
 * step's result. Servers run through {@link ProcessRunner} in the OS sandbox, without network unless the user's settings
 * allow it through the proxy, within memory and CPU-time limits, and stop when idle, on {@code /lsp off} and at exit. A
 * crashed server restarts once; a second crash turns it off for the session.
 */
public final class LanguageServers implements AutoCloseable {

    static final String HEAD = "Language server diagnostics after this step (languageServers in settings):";
    static final int MESSAGE_CHARS = 300;
    static final int CRASHES_ALLOWED = 1;
    static final Duration WATCH_EVERY = Duration.ofSeconds(2);
    static final Duration PENDING_FOR = Duration.ofMinutes(10);
    /** Spec 225: what to do when a Maven project misses something on this computer; the guide's section has the commands. */
    static final String GET_MISSING =
            "Maven hasn't downloaded that to this computer; how to get it: user guide, Missing Maven plugins";
    /** The most of a message that is looked at for {@link #MISSING}. */
    private static final int LOOKED_AT = 2000;

    private static final String COORDINATES = "[A-Za-z0-9_.-]{1,200}(?::[A-Za-z0-9_.-]{1,200}){2,4}";
    /** How jdtls says that a plugin, a dependency, or a parent or imported POM isn't in the local repository. */
    private static final Pattern MISSING = Pattern.compile("\\bPlugin " + COORDINATES
            + " or one of its dependencies could not be resolved|\\bMissing artifact " + COORDINATES
            + "|\\bNon-resolvable (?:parent|import) POM\\b[^\\n]{0,600}? could not be resolved: " + COORDINATES);

    private static final DateTimeFormatter CLOCK = DateTimeFormatter.ofPattern("HH:mm:ss");

    /** Why a server isn't used: its program isn't on {@code PATH}, or the settings turn it off. */
    private record Config(
            LanguageServerSettings.Server server, Executable exe, String unavailable, List<PathMatcher> files) {}

    private record Key(String server, Path root) {}

    /** A file whose diagnostics haven't reached the agent that changed it yet. */
    private record Pending(Key key, Path file, long sinceNanos) {}

    /** One server's report for a step, for {@code /lsp}. */
    private record Report(String server, String at, int errors, int warnings, int files, List<String> lines) {}

    private final Map<String, Config> configs = new LinkedHashMap<>();
    private final ProcessRunner runner;
    private final Path workspace;
    private final Path home;
    private final boolean trusted;
    private final EventBus bus;
    private final Supplier<Origin> origin;
    private final Predicate<Path> readable;
    /** Whether a path, in the workspace or not, is hidden from the agent: no message names it. */
    private final Predicate<Path> hidden;

    private final Map<Key, LspServer> running = new LinkedHashMap<>();
    private final Map<String, Integer> crashes = new LinkedHashMap<>();
    private final Map<String, String> disabled = new LinkedHashMap<>();
    private final Map<String, String> lastStop = new LinkedHashMap<>();
    private final Map<String, Report> last = new LinkedHashMap<>();
    private final Map<String, Set<String>> stepChanges = new LinkedHashMap<>();
    private final Map<String, List<Pending>> pending = new LinkedHashMap<>();
    /** Agents told a server was turned off for the session, so each hears it once. */
    private final Set<String> told = new LinkedHashSet<>();

    private volatile boolean on = true;
    private volatile boolean closed;
    /** Runs on the start thread right before a server's process starts; tests use it to order a stop against a start. */
    volatile Runnable beforeStart = () -> {};
    /** Spec 202: how long {@link #close} waits for a start that is already running. */
    static final java.time.Duration START_WAIT = java.time.Duration.ofSeconds(10);
    /** Starts every server: bubblewrap's --die-with-parent ends a child when the thread that started it ends. */
    private final ExecutorService starter = Executors.newSingleThreadExecutor(
            r -> Thread.ofPlatform().daemon().name("lsp-start").unstarted(r));

    private final java.util.concurrent.ScheduledFuture<?> watching;
    private final ScheduledExecutorService watch = Executors.newSingleThreadScheduledExecutor(
            r -> Thread.ofPlatform().daemon().name("lsp-watch").unstarted(r));

    /**
     * @param workspace the workspace's real path
     * @param home where {@code ~/…} folders and the servers' caches are
     * @param trusted whether the project is trusted: servers may run its code (a workspace {@code typescript}, Gradle build
     *     scripts, a {@code .venv}), so they start only in a trusted project
     * @param readable whether the agent may read a workspace path and it goes through no link
     *     ({@code FilePolicy.readsPlain}): asked before every read of a file for a server
     */
    public LanguageServers(
            LanguageServerSettings settings,
            ProcessRunner runner,
            Path workspace,
            Path home,
            boolean trusted,
            EventBus bus,
            Supplier<Origin> origin,
            Predicate<Path> readable) {
        this(settings, runner, workspace, home, trusted, bus, origin, readable, p -> false);
    }

    /** As above; {@code hidden} says whether a path is hidden from the agent, so that no message names it. */
    public LanguageServers(
            LanguageServerSettings settings,
            ProcessRunner runner,
            Path workspace,
            Path home,
            boolean trusted,
            EventBus bus,
            Supplier<Origin> origin,
            Predicate<Path> readable,
            Predicate<Path> hidden) {
        this.readable = readable;
        this.hidden = hidden;
        this.runner = runner;
        this.workspace = workspace;
        this.home = home;
        this.trusted = trusted;
        this.bus = bus;
        this.origin = origin;
        for (LanguageServerSettings.Server s : settings.servers().values()) {
            Executable exe = null;
            String why = null;
            if (!s.enabled()) {
                why = "turned off in settings";
            } else {
                try {
                    exe = Executables.resolve(s.command(), workspace).orElse(null);
                    if (exe == null) {
                        why = s.command() + " not found on PATH";
                    }
                } catch (IllegalArgumentException e) {
                    why = e.getMessage();
                }
            }
            configs.put(
                    s.name(),
                    new Config(
                            s,
                            exe,
                            why,
                            s.files().stream().map(LanguageServers::matcher).toList()));
        }
        bus.subscribe(this::onEvent);
        long every = WATCH_EVERY.toMillis();
        watching = watch.scheduleWithFixedDelay(this::watchOnce, every, every, TimeUnit.MILLISECONDS);
    }

    /** Whether any server could start here: trusted, and one has its program. */
    public boolean any() {
        return trusted && configs.values().stream().anyMatch(c -> c.unavailable() == null);
    }

    /** {@code /lsp on|off}, for this session; off stops every running server. */
    public void turn(boolean value, String by) {
        on = value;
        if (!value) {
            stopAll("off");
        }
        bus.publish(origin.get(), "lsp.toggled", Json.object().put("on", value).put("by", by));
    }

    // --- Following changes ----------------------------------------------------------------------

    private static boolean tracked(String agent) {
        return !agent.startsWith("hook-") && !agent.startsWith("plugin-") && !agent.equals("dictation");
    }

    private void onEvent(Event e) {
        if (!(e.type().equals("file.changed") || e.type().equals("folder.deleted")) || !tracked(e.agent())) {
            return;
        }
        String path = e.body().path("path").asText("");
        if (path.isEmpty()) {
            return;
        }
        synchronized (this) {
            stepChanges.computeIfAbsent(e.agent(), k -> new LinkedHashSet<>()).add(path);
        }
    }

    /** Before a step's code runs: its changes start from nothing. */
    public synchronized void beginStep(String agent) {
        stepChanges.remove(agent);
    }

    private synchronized List<String> takeChanges(String agent) {
        Set<String> s = stepChanges.remove(agent);
        return s == null ? List.of() : List.copyOf(s);
    }

    static PathMatcher matcher(String glob) {
        String g = glob.contains("/") ? glob : "**/" + glob;
        PathMatcher m = FileSystems.getDefault().getPathMatcher("glob:" + g);
        if (!g.startsWith("**/")) {
            return m;
        }
        // "**/x" also matches x at the root.
        PathMatcher root = FileSystems.getDefault().getPathMatcher("glob:" + g.substring(3));
        return p -> m.matches(p) || root.matches(p);
    }

    /** The first server, in settings order, whose globs match a workspace-relative path; null for none. */
    LanguageServerSettings.Server serverFor(String rel) {
        Path p = Path.of(rel);
        for (Config c : configs.values()) {
            if (c.files().stream().anyMatch(m -> m.matches(p))) {
                return c.server();
            }
        }
        return null;
    }

    /** The nearest folder above the file, inside the workspace, that holds a root marker; the workspace otherwise. */
    Path rootFor(LanguageServerSettings.Server s, Path file) {
        Path dir = file.getParent();
        while (dir != null && dir.startsWith(workspace)) {
            for (String m : s.rootMarkers()) {
                if (Files.exists(dir.resolve(m))) {
                    return dir;
                }
            }
            if (dir.equals(workspace)) {
                break;
            }
            dir = dir.getParent();
        }
        return workspace;
    }

    // --- After a step ---------------------------------------------------------------------------

    /**
     * After an agent's step: the diagnostics for the files it changed, and any that came late for earlier steps; "" for
     * nothing to say. Waits at most the servers' {@code wait}, less once {@code stop} says so (Esc).
     */
    public String afterStep(Origin who, int step, BooleanSupplier stop) {
        String agent = who.agent();
        List<String> changed = takeChanges(agent);
        List<Pending> earlier;
        synchronized (this) {
            earlier = pending.remove(agent);
        }
        if (!on || !trusted || closed || changed.isEmpty() && earlier == null) {
            return "";
        }
        long t0 = System.nanoTime();
        // Which server and root each changed file goes to.
        Map<Key, List<Path>> byServer = new LinkedHashMap<>();
        List<String> notes = new ArrayList<>();
        Set<String> offNamed = new LinkedHashSet<>();
        for (String rel : changed) {
            Path abs = workspace.resolve(rel).normalize();
            if (!abs.startsWith(workspace)) {
                continue;
            }
            LanguageServerSettings.Server s =
                    serverFor(workspace.relativize(abs).toString());
            if (s == null) {
                continue;
            }
            Config c = configs.get(s.name());
            if (c.unavailable() != null) {
                continue;
            }
            synchronized (this) {
                if (disabled.containsKey(s.name())) {
                    if (told.add(agent + "/" + s.name()) && offNamed.add(s.name())) {
                        notes.add("- " + label(s) + ": off for this session: " + disabled.get(s.name()));
                    }
                    continue;
                }
            }
            byServer.computeIfAbsent(new Key(s.name(), rootFor(s, abs)), k -> new ArrayList<>())
                    .add(abs);
        }
        Map<Key, LspServer> used = new LinkedHashMap<>();
        Map<Key, Set<Path>> files = new LinkedHashMap<>();
        for (var e : byServer.entrySet()) {
            LspServer srv = obtain(e.getKey());
            if (srv == null) {
                continue;
            }
            srv.sync(e.getValue());
            used.put(e.getKey(), srv);
            // A deleted or too large file is closed or never opened: there is nothing to wait for.
            Set<Path> checked = new LinkedHashSet<>();
            e.getValue().stream().filter(f -> opens(f) && !srv.hides(f)).forEach(checked::add);
            if (!checked.isEmpty()) {
                files.computeIfAbsent(e.getKey(), k -> new LinkedHashSet<>()).addAll(checked);
            } else {
                used.remove(e.getKey());
            }
        }
        Set<Key> late = new LinkedHashSet<>();
        if (earlier != null) {
            for (Pending p : earlier) {
                if (System.nanoTime() - p.sinceNanos() > PENDING_FOR.toNanos()) {
                    continue;
                }
                LspServer srv;
                synchronized (this) {
                    srv = running.get(p.key());
                }
                if (srv == null || srv.state() == LspServer.State.STOPPED) {
                    continue;
                }
                if (!files.containsKey(p.key())) {
                    late.add(p.key());
                }
                used.putIfAbsent(p.key(), srv);
                files.computeIfAbsent(p.key(), k -> new LinkedHashSet<>()).add(p.file());
            }
        }
        List<String> lines = new ArrayList<>(notes);
        for (var e : used.entrySet()) {
            Key key = e.getKey();
            LspServer srv = e.getValue();
            Set<Path> fs = files.get(key);
            boolean onlyLate = late.contains(key);
            long deadline = t0 + srv.config.maxWait().toNanos();
            // A server that has been starting for longer than its wait gets no more of this step's time.
            if (srv.state() == LspServer.State.STARTING) {
                deadline = Math.min(
                        deadline, srv.launchedNanos + srv.config.maxWait().toNanos());
            }
            if (onlyLate) {
                deadline = System.nanoTime();
            }
            LspServer.Waited w = srv.await(fs, deadline, srv.config.settle(), stop);
            // Known once it runs: a file its sandbox hides was never sent, so nothing will come for it.
            fs.removeIf(srv::hides);
            if (fs.isEmpty()) {
                continue;
            }
            lines.addAll(report(who, step, key, srv, fs, w, onlyLate, t0));
        }
        if (lines.isEmpty()) {
            return "";
        }
        return "\n\n" + HEAD + "\n" + String.join("\n", lines);
    }

    /** Whether a changed file is one a server opens: the agent may read it, and it is a file that isn't too large. */
    private boolean opens(Path f) {
        try {
            return readable(f)
                    && Files.isRegularFile(f, LinkOption.NOFOLLOW_LINKS)
                    && Files.size(f) <= LspServer.MAX_FILE;
        } catch (IOException e) {
            return false;
        }
    }

    /** The running server for a key, started now if there is none. Null when it is off for the session. */
    private synchronized LspServer obtain(Key key) {
        LspServer s = running.get(key);
        if (s != null && s.state() != LspServer.State.STOPPED) {
            return s;
        }
        if (disabled.containsKey(key.server()) || closed) {
            return null;
        }
        return launch(key, List.of());
    }

    /** Starts a server for {@code key} on the start thread; {@code reopen} are files a crashed one had open. Call holding this. */
    private LspServer launch(Key key, List<Path> reopen) {
        Config c = configs.get(key.server());
        LspServer s = new LspServer(c.server(), key.root(), this::textFor, new LspServer.Events() {
            @Override
            public void ready(LspServer srv, long durationMs) {
                bus.publish(
                        origin.get(),
                        "lsp.started",
                        Json.object()
                                .put("server", srv.name())
                                .put("command", srv.config.command())
                                .put("root", shown(srv.root))
                                .put("durationMs", durationMs));
            }

            @Override
            public void ended(LspServer srv, String why, String reason) {
                crashed(key, srv, why, reason);
            }

            @Override
            public void applyEditRefused(LspServer srv, String why) {
                // Spec 180: a server asked to edit files by itself; nothing changed.
                bus.publish(
                        origin.get(),
                        "code.refused",
                        Json.object()
                                .put("op", "applyEdit")
                                .put("server", srv.name())
                                .put("via", "applyEdit")
                                .put("reason", why));
            }
        });
        running.put(key, s);
        if (!reopen.isEmpty()) {
            s.sync(reopen);
        }
        starter.execute(() -> {
            if (closed) {
                return; // Spec 202: the session closed before this start ran
            }
            try {
                beforeStart.run();
                s.attach(start(c, key.root()));
            } catch (RuntimeException | IOException e) {
                s.failed("it couldn't start: "
                        + (e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage()));
            } catch (Error e) {
                s.failed("it couldn't start: " + e);
            }
        });
        return s;
    }

    /** Starts the process: its program, arguments and environment with {@code {cache}} filled in, in the OS sandbox. */
    private ProcessRunner.Live start(Config c, Path root) throws IOException {
        LanguageServerSettings.Server s = c.server();
        Path cache = cacheFor(s.name(), root);
        List<String> args = s.args().stream()
                .map(a -> a.replace("{cache}", cache.toString()))
                .toList();
        Map<String, String> env = new LinkedHashMap<>();
        StringBuilder path = new StringBuilder();
        Set<String> dirs = new LinkedHashSet<>();
        if (c.exe().searchDir() != null) {
            dirs.add(c.exe().searchDir().toString());
        }
        for (String p : s.programs()) {
            Optional<Executable> x;
            try {
                x = Executables.resolve(p, workspace);
            } catch (IllegalArgumentException e) {
                continue;
            }
            x.map(Executable::searchDir).ifPresent(d -> dirs.add(d.toString()));
        }
        dirs.forEach(d -> path.append(d).append(':'));
        path.append("/usr/bin:/bin:/usr/sbin:/sbin");
        env.put("PATH", path.toString());
        s.env()
                .forEach((k, v) ->
                        env.put(k, v.replace("{cache}", cache.toString()).replace("{home}", home.toString())));
        List<Path> writable = new ArrayList<>();
        writable.add(cache);
        for (String w : s.writable()) {
            Path p = home.resolve(w.substring(2)).normalize();
            Files.createDirectories(p);
            writable.add(p);
        }
        boolean network = s.network();
        if (network) {
            ChildSandbox.ProxyRoute route = runner.sandbox().route();
            if (route == null) {
                throw new IllegalStateException("network: true needs the egress proxy, and this session has none");
            }
            String proxy = "http://" + route.user() + ":" + route.password() + "@127.0.0.1:" + route.port();
            for (String k : List.of("HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy")) {
                env.put(k, proxy);
            }
            env.put("NO_PROXY", "localhost,127.0.0.1");
            env.put("no_proxy", "localhost,127.0.0.1");
        }
        return runner.start(c.exe(), args, root, env, new ChildSandbox.Grants(writable, network, false));
    }

    /**
     * The server's own cache folder for this root, outside the workspace and {@code ~/.jharness} (which children can't
     * read): {@code ~/.cache/jharness/lsp/NAME/HASH}, owner-only.
     */
    Path cacheFor(String server, Path root) throws IOException {
        String hash;
        try {
            hash = HexFormat.of()
                    .formatHex(MessageDigest.getInstance("SHA-256")
                            .digest(root.toString().getBytes(StandardCharsets.UTF_8)))
                    .substring(0, 16);
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
        Path base = home.resolve(".cache").resolve("jharness").resolve("lsp");
        Path dir = base.resolve(server).resolve(hash);
        Files.createDirectories(dir);
        try {
            Files.setPosixFilePermissions(dir, PosixFilePermissions.fromString("rwx------"));
        } catch (UnsupportedOperationException e) {
            // Not a POSIX file system.
        }
        return dir;
    }

    /** A server ended by itself, failed to start or went over a limit: restart it once, then turn it off for the session. */
    private void crashed(Key key, LspServer srv, String why, String reason) {
        List<Path> reopen;
        int n;
        boolean off;
        synchronized (this) {
            if (running.get(key) != srv) {
                return;
            }
            running.remove(key);
            if (closed) {
                return;
            }
            n = crashes.merge(key.server(), 1, Integer::sum);
            off = n > CRASHES_ALLOWED;
            lastStop.put(key.server(), why);
            reopen = srv.files();
            if (off) {
                disabled.put(
                        key.server(), (n == 2 ? "it stopped twice" : "it stopped " + n + " times") + "; last: " + why);
            } else if (on) {
                launch(key, reopen);
            }
        }
        bus.publish(
                origin.get(),
                "lsp.stopped",
                Json.object()
                        .put("server", key.server())
                        .put("root", shown(key.root()))
                        .put("reason", reason)
                        .put("message", why)
                        .put("restarting", !off && on)
                        .put("disabled", off)
                        .put("durationMs", (System.nanoTime() - srv.launchedNanos) / 1_000_000));
        if (off) {
            stopAll(key.server(), "disabled");
        }
    }

    /** Builds one server's lines for the step and records them for {@code /lsp}. */
    private List<String> report(
            Origin who, int step, Key key, LspServer srv, Set<Path> fs, LspServer.Waited w, boolean onlyLate, long t0) {
        LanguageServerSettings.Server s = srv.config;
        long waited = (System.nanoTime() - t0) / 1_000_000;
        List<String> lines = new ArrayList<>();
        ObjectNode ev = Json.object()
                .put("server", s.name())
                .put("root", shown(key.root()))
                .put("step", step)
                .put("files", fs.size())
                .put("waitedMs", waited)
                .put("outcome", w.name().toLowerCase(java.util.Locale.ROOT))
                .put("late", onlyLate);
        if (w == LspServer.Waited.STARTING || w == LspServer.Waited.STOPPED) {
            if (w == LspServer.Waited.STARTING) {
                keepPending(who.agent(), key, fs);
            }
            if (!onlyLate) {
                lines.add("- " + label(s) + ": "
                        + (w == LspServer.Waited.STARTING
                                ? "still starting; its diagnostics come with a later step"
                                : "stopped while checking" + (srv.endedFor() == null ? "" : ": " + srv.endedFor())));
                bus.publish(
                        who,
                        "lsp.diagnostics",
                        ev.put("errors", 0).put("warnings", 0).put("shown", 0));
            }
            return lines;
        }
        Map<Path, List<LspServer.Diagnostic>> mine = srv.freshFor(fs);
        Set<Path> missing = new LinkedHashSet<>(fs);
        missing.removeAll(mine.keySet());
        if (!missing.isEmpty()) {
            keepPending(who.agent(), key, missing);
        }
        if (onlyLate && mine.isEmpty()) {
            return lines;
        }
        Map<Path, List<LspServer.Diagnostic>> others = srv.othersSince(t0, fs);
        int errors = 0;
        int warnings = 0;
        boolean notDownloaded = false;
        // Errors first, then warnings; the edited files before the others, each file's in the server's order.
        List<String> all = new ArrayList<>();
        for (boolean wantErrors : new boolean[] {true, false}) {
            for (Map<Path, List<LspServer.Diagnostic>> group : List.of(mine, others)) {
                for (var e : group.entrySet()) {
                    for (LspServer.Diagnostic d : e.getValue()) {
                        if (wantErrors ? d.error() : d.warning()) {
                            all.add("  - " + line(e.getKey(), d));
                            notDownloaded |= missesFromMaven(e.getKey(), d);
                        }
                    }
                }
            }
            if (wantErrors) {
                errors = all.size();
            } else {
                warnings = all.size() - errors;
            }
        }
        List<String> shown = all.subList(0, Math.min(all.size(), s.maxDiagnostics()));
        int hidden = all.size() - shown.size();
        String counts = count(errors, "error") + ", " + count(warnings, "warning");
        String where = mine.size() == 1 ? shown(mine.keySet().iterator().next()) : mine.size() + " files";
        String head = "- " + label(s) + (onlyLate ? " (for earlier edits)" : "") + ": ";
        Map.Entry<Path, LspServer.Diagnostic> broken = srv.projectError();
        if (errors + warnings == 0) {
            notDownloaded = mine.isEmpty() && broken != null && missesFromMaven(broken.getKey(), broken.getValue());
            head += mine.isEmpty()
                    ? "no diagnostics yet within " + seconds(s.maxWait().toMillis())
                            + (broken == null ? "; they come with a later step" : notLoaded(broken))
                    : "no errors or warnings in " + where;
        } else {
            head += counts + (mine.isEmpty() ? "" : " (checked " + where + ")");
        }
        lines.add(head);
        lines.addAll(shown);
        if (hidden > 0) {
            lines.add("  - " + hidden + " more not shown (languageServers." + s.name() + ".maxDiagnostics)");
        }
        if (notDownloaded) {
            lines.add("  - " + GET_MISSING);
        }
        bus.publish(
                who,
                "lsp.diagnostics",
                ev.put("errors", errors).put("warnings", warnings).put("shown", shown.size()));
        synchronized (this) {
            last.put(
                    s.name(),
                    new Report(
                            s.name(),
                            LocalTime.now(java.time.ZoneId.systemDefault()).format(CLOCK),
                            errors,
                            warnings,
                            mine.size(),
                            List.copyOf(shown)));
        }
        return lines;
    }

    private synchronized void keepPending(String agent, Key key, Set<Path> fs) {
        List<Pending> l = pending.computeIfAbsent(agent, k -> new ArrayList<>());
        long now = System.nanoTime();
        for (Path f : fs) {
            if (l.stream().noneMatch(p -> p.key().equals(key) && p.file().equals(f))) {
                l.add(new Pending(key, f, now));
            }
        }
    }

    /** {@code src/Main.java:12:5: error: cannot find symbol [javac 1234]}, one line, cut to {@link #MESSAGE_CHARS}. */
    String line(Path file, LspServer.Diagnostic d) {
        String msg = d.message().strip();
        int nl = msg.indexOf('\n');
        if (nl >= 0) {
            msg = msg.substring(0, nl).strip() + " …";
        }
        if (msg.length() > MESSAGE_CHARS) {
            msg = msg.substring(0, MESSAGE_CHARS) + "…";
        }
        String tag = (d.source() + " " + d.code()).strip();
        return shown(file) + ":" + d.line() + ":" + d.column() + ": " + (d.error() ? "error" : "warning") + ": " + msg
                + (tag.isEmpty() ? "" : " [" + tag + "]");
    }

    /**
     * Spec 225: whether an error says that a Maven project needs a plugin, a dependency or a parent that isn't on this
     * computer. Its text comes from the server and the project, so it only decides whether to add {@link #GET_MISSING}.
     */
    static boolean missesFromMaven(Path file, LspServer.Diagnostic d) {
        Path name = file.getFileName();
        String m = d.message();
        return d.error()
                && name != null
                && name.toString().equals("pom.xml")
                && MISSING.matcher(m.length() > LOOKED_AT ? m.substring(0, LOOKED_AT) : m)
                        .find();
    }

    /** Spec 225: why the server has nothing to say about a file: its project file has an error. */
    String notLoaded(Map.Entry<Path, LspServer.Diagnostic> broken) {
        return "; the server couldn't load the project: " + line(broken.getKey(), broken.getValue());
    }

    /**
     * The text of a file for a server: the only way the host reads one for it, on opening, changing and after a restart
     * ({@link LspServer} leaves out what that server's own sandbox hides). Each time the file must be one the agent may
     * read, and it is opened folder by folder without following a link. UTF-8, or Latin-1 when it isn't; null when it may
     * not be read, isn't a plain file or is too large.
     */
    private String textFor(Path f) {
        if (!readable(f)) {
            return null;
        }
        byte[] b;
        try {
            b = WorkspaceEdits.readBytes(workspace, f, LspServer.MAX_FILE, () -> {});
        } catch (WorkspaceEdits.Refused e) {
            return null;
        }
        if (b == null) {
            return null;
        }
        try {
            return StandardCharsets.UTF_8
                    .newDecoder()
                    .onMalformedInput(CodingErrorAction.REPORT)
                    .decode(ByteBuffer.wrap(b))
                    .toString();
        } catch (CharacterCodingException e) {
            return new String(b, StandardCharsets.ISO_8859_1);
        }
    }

    /** Whether the agent may read this workspace path and it goes through no link. */
    boolean readable(Path f) {
        return f.startsWith(workspace) && !f.equals(workspace) && readable.test(f);
    }

    boolean hidden(Path f) {
        return hidden.test(f);
    }

    static String label(LanguageServerSettings.Server s) {
        return s.name() + " (" + s.command() + ")";
    }

    /** A path as the workspace names it ({@code .} for its root), or absolute outside it. */
    String shown(Path p) {
        if (p.startsWith(workspace)) {
            String r = workspace.relativize(p).toString().replace('\\', '/');
            return r.isEmpty() ? "." : r;
        }
        return p.toString();
    }

    static String count(int n, String what) {
        return n + " " + what + (n == 1 ? "" : "s");
    }

    static String seconds(long ms) {
        return String.format(java.util.Locale.ROOT, "%.1f s", ms / 1000.0);
    }

    // --- Spec 180: api.code ---------------------------------------------------------------------

    private CodeEdits code;

    /** Spec 180 (D-229): rename, organize imports and code actions through these servers, for {@code api.code}. */
    public synchronized CodeEdits code() {
        if (code == null) {
            code = new CodeEdits(this, workspace);
        }
        return code;
    }

    /** The server for a file, ready, and what the settings say about it. */
    record Located(LspServer server, LanguageServerSettings.Server config, String rel) {}

    /**
     * The ready server that checks {@code file} (a real path in the workspace), started now if it isn't running, waiting for
     * its start at most its {@code request}. Fails saying why there is none.
     */
    Located locate(Path file) throws CodeEdits.Failed {
        if (!trusted) {
            throw new CodeEdits.Failed(
                    "language servers don't start in an untrusted project (they may run its code), and api.code needs one; "
                            + "the user can trust the project");
        }
        if (closed) {
            throw new CodeEdits.Failed("the session is ending");
        }
        if (!on) {
            throw new CodeEdits.Failed(
                    "language servers are off for this session (the user turned them off with /lsp off; /lsp on turns them on)");
        }
        if (!file.startsWith(workspace) || file.equals(workspace)) {
            throw new CodeEdits.Failed(file + " is outside the workspace");
        }
        String rel = shown(file);
        LanguageServerSettings.Server s = serverFor(rel);
        if (s == null) {
            throw new CodeEdits.Failed("no language server checks " + rel + " (languageServers in settings: "
                    + String.join(
                            ", ",
                            configs.values().stream()
                                    .map(c -> c.server().name() + " "
                                            + String.join(" ", c.server().files()))
                                    .toList())
                    + ")");
        }
        Config c = configs.get(s.name());
        if (c.unavailable() != null) {
            throw new CodeEdits.Failed(label(s) + " checks " + rel + " but can't run here: " + c.unavailable());
        }
        LspServer srv;
        synchronized (this) {
            if (disabled.containsKey(s.name())) {
                throw new CodeEdits.Failed(label(s) + " is off for this session: " + disabled.get(s.name()));
            }
            srv = obtain(new Key(s.name(), rootFor(s, file)));
        }
        if (srv == null) {
            throw new CodeEdits.Failed(label(s) + " is off for this session");
        }
        long deadline = System.nanoTime() + s.edits().request().toNanos();
        LspServer.State state = srv.awaitReady(deadline);
        if (state != LspServer.State.READY) {
            if (state == LspServer.State.STOPPED) {
                throw new CodeEdits.Failed(
                        label(s) + " stopped" + (srv.endedFor() == null ? "" : ": " + srv.endedFor()));
            }
            throw new CodeEdits.Failed(label(s) + " is still starting after "
                    + LanguageServerSettings.text(s.edits().request()) + " (languageServers." + s.name()
                    + ".request); try again later");
        }
        return new Located(srv, s, rel);
    }

    /** Whether a server is still the running, ready one for its root. */
    synchronized boolean current(LspServer s) {
        return running.containsValue(s) && s.state() == LspServer.State.READY;
    }

    /** Whether a workspace-relative path is one of {@code server}'s files. */
    boolean checks(LanguageServerSettings.Server server, String rel) {
        Config c = configs.get(server.name());
        Path p = Path.of(rel);
        return c != null && c.files().stream().anyMatch(m -> m.matches(p));
    }

    // --- Watching -------------------------------------------------------------------------------

    /** Every few seconds: stops servers idle for longer than {@code idle}, and kills those over their memory or CPU-time limit. */
    void watchOnce() {
        watchAt(System.nanoTime());
    }

    /** {@link #watchOnce} as if the clock read {@code now}. */
    void watchAt(long now) {
        try {
            List<Map.Entry<Key, LspServer>> all;
            synchronized (this) {
                all = new ArrayList<>(running.entrySet());
            }
            for (var e : all) {
                LspServer s = e.getValue();
                if (s.state() == LspServer.State.STOPPED) {
                    continue;
                }
                if (s.state() == LspServer.State.READY
                        && now - s.lastUsedNanos() > s.config.idle().toNanos()) {
                    stopOne(e.getKey(), s, "idle", "not used for " + LanguageServerSettings.text(s.config.idle()));
                    continue;
                }
                ProcessRunner.Live live = s.live();
                if (live == null || !live.alive()) {
                    continue;
                }
                String over = overLimit(s.config, ProcessUsage.of(live.handle()));
                if (over != null) {
                    s.kill(over);
                }
            }
        } catch (RuntimeException e) {
            // The next round tries again.
        }
    }

    /** Why a reading is over the server's limits, or null. */
    static String overLimit(LanguageServerSettings.Server s, ProcessUsage.Reading r) {
        if (r.residentBytes() > s.memoryBytes()) {
            return "it used more than " + (s.memoryBytes() >> 20) + " MB of memory (languageServers." + s.name()
                    + ".memory)";
        }
        if (r.cpu().compareTo(s.cpu()) > 0) {
            return "it used more than " + LanguageServerSettings.text(s.cpu()) + " of CPU time (languageServers."
                    + s.name() + ".cpu)";
        }
        return null;
    }

    private void stopOne(Key key, LspServer s, String reason, String message) {
        synchronized (this) {
            if (running.get(key) != s) {
                return;
            }
            running.remove(key);
        }
        s.stop();
        bus.publish(
                origin.get(),
                "lsp.stopped",
                Json.object()
                        .put("server", key.server())
                        .put("root", shown(key.root()))
                        .put("reason", reason)
                        .put("message", message)
                        .put("restarting", false)
                        .put("disabled", false)
                        .put("durationMs", (System.nanoTime() - s.launchedNanos) / 1_000_000));
    }

    private void stopAll(String reason) {
        stopAll(null, reason);
    }

    /** Stops every running server, or every one of {@code server}'s. */
    private void stopAll(String server, String reason) {
        List<Map.Entry<Key, LspServer>> all;
        synchronized (this) {
            all = new ArrayList<>(running.entrySet());
        }
        for (var e : all) {
            if (server == null || e.getKey().server().equals(server)) {
                stopOne(
                        e.getKey(),
                        e.getValue(),
                        reason,
                        switch (reason) {
                            case "off" -> "turned off for this session with /lsp off";
                            case "exit" -> "the session ended";
                            default -> "turned off for this session";
                        });
            }
        }
    }

    // --- /lsp -----------------------------------------------------------------------------------

    /** {@code /lsp}: each server, its state, and its last diagnostics. */
    public synchronized List<String> describe() {
        List<String> out = new ArrayList<>();
        if (!trusted) {
            out.add(
                    "Language servers don't start in an untrusted project: they may run its code. Trust the project to use them.");
        } else if (!on) {
            out.add("Language servers are off for this session; /lsp on turns them on.");
        } else {
            out.add("Language servers (languageServers in settings; /lsp off turns them off for this session):");
        }
        for (Config c : configs.values()) {
            LanguageServerSettings.Server s = c.server();
            String state;
            List<LspServer> mine = running.entrySet().stream()
                    .filter(e -> e.getKey().server().equals(s.name()))
                    .map(Map.Entry::getValue)
                    .toList();
            if (c.unavailable() != null) {
                state = c.unavailable();
            } else if (disabled.containsKey(s.name())) {
                state = "off for this session: " + disabled.get(s.name());
            } else if (!mine.isEmpty()) {
                List<String> parts = new ArrayList<>();
                for (Map.Entry<Key, LspServer> e : running.entrySet()) {
                    if (e.getKey().server().equals(s.name())) {
                        LspServer x = e.getValue();
                        parts.add((x.state() == LspServer.State.READY
                                        ? "running"
                                        : x.state() == LspServer.State.STARTING ? "starting" : "stopped")
                                + " in " + shown(e.getKey().root()) + ", " + count(x.openFiles(), "file") + " open");
                    }
                }
                state = String.join("; ", parts);
            } else {
                state = "starts when the agent edits " + String.join(", ", s.files())
                        + (lastStop.containsKey(s.name()) ? " (last stop: " + lastStop.get(s.name()) + ")" : "");
            }
            out.add("  " + label(s) + ": " + state);
            Report r = last.get(s.name());
            if (r != null) {
                out.add("    last diagnostics at " + r.at() + ": " + count(r.errors(), "error") + ", "
                        + count(r.warnings(), "warning") + " in " + count(r.files(), "file"));
                r.lines().stream().limit(10).forEach(l -> out.add("    " + l.strip()));
            }
        }
        return out;
    }

    /** The running servers' processes, for tests that check none is left behind. */
    synchronized List<ProcessHandle> processes() {
        List<ProcessHandle> out = new ArrayList<>();
        for (LspServer s : running.values()) {
            ProcessRunner.Live l = s.live();
            if (l != null) {
                out.add(l.handle());
            }
        }
        return out;
    }

    @Override
    public void close() {
        closed = true;
        watching.cancel(false);
        watch.shutdownNow();
        stopAll("exit");
        // Spec 202: a start already running finishes here and its process is stopped at once (LspServer.attach), so
        // nothing it makes (the server's cache folder, its process) comes after close.
        starter.shutdown();
        try {
            starter.awaitTermination(START_WAIT.toMillis(), TimeUnit.MILLISECONDS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }
}
