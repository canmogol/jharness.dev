package dev.jharness.process;

import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import java.io.File;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.Reader;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.TimeUnit;
import java.util.function.Function;
import java.util.function.Supplier;

/**
 * The only place JHarness starts a process (constitution Article IV, D-008). It takes an argv list,
 * never a command string; the executable comes from {@link Executables}; the environment is cleared
 * except for named variables; the executable must still be the file it resolved to; argument sizes are capped;
 * stdin is empty; the whole process tree is killed on timeout (D-028), once git had a moment to clean up; and
 * every process runs inside the OS sandbox, or not at all (D-048).
 */
public final class ProcessRunner {

    /** Output kept from the start of a run for parsing and the session log. */
    public static final int FULL_OUTPUT_CHARS = 1 << 20;

    private final EventBus bus;
    private final Supplier<Origin> origin;
    private final int outputChars;
    private final ChildSandbox sandbox;

    public ProcessRunner(EventBus bus, Supplier<Origin> origin, int outputChars, ChildSandbox sandbox) {
        this.bus = bus;
        this.origin = origin;
        this.outputChars = outputChars;
        this.sandbox = java.util.Objects.requireNonNull(sandbox, "sandbox");
    }

    /** Spec 201 test hooks: right before each read-back path is opened, and after the sandbox's arguments are made, right before the child starts. */
    private volatile Runnable beforeOpen = ProcessRunner::nothing;

    private volatile Runnable beforeStart = ProcessRunner::nothing;

    /** Spec 201: tests swap a checked path for a link here; not reachable from agent JavaScript or configuration. */
    void beforeStart(Runnable r) {
        beforeStart = java.util.Objects.requireNonNull(r, "r");
    }

    /** Spec 201: as {@link #beforeStart}, before each path the run reads back is opened. */
    void beforeOpen(Runnable r) {
        beforeOpen = java.util.Objects.requireNonNull(r, "r");
    }

    /** Waits for a started process, and says whether it ended within its time. */
    @FunctionalInterface
    interface Waiting {
        boolean ended(Process p, List<String> args, Duration timeout) throws InterruptedException;
    }

    private volatile Waiting waiting = (p, args, timeout) -> p.waitFor(timeout.toMillis(), TimeUnit.MILLISECONDS);

    /** Tests let a run's time end at a moment of their choice here, such as once the program has got somewhere. */
    void waiting(Waiting w) {
        waiting = java.util.Objects.requireNonNull(w, "w");
    }

    /** What happens to a process whose time ran out, or that the user stops. */
    public enum Ending {
        /** It is killed at once, with all it started. */
        AT_ONCE,
        /**
         * It is asked to end first (SIGTERM) and killed after {@link #ASKED} at most. For git only: it then removes its lock
         * files, which would stop later git commands, and a clone whose commits haven't all arrived.
         */
        ASK_FIRST
    }

    /** Spec 201: the sandbox's argv and descriptors for a run; a refusal is published as {@code process.refused}. */
    private ChildSandbox.Launch prepare(
            Executable exe, List<String> argv, Path cwd, ChildSandbox.Grants grants, Map<String, String> childEnv) {
        try {
            return sandbox.prepare(argv, cwd, grants, childEnv, beforeOpen);
        } catch (OperationException ex) {
            bus.publish(
                    origin.get(),
                    "process.refused",
                    Json.object()
                            .put("executable", exe.name())
                            .put("path", exe.path().toString())
                            .put("reason", ex.getMessage()));
            throw ex;
        }
    }

    /**
     * Spec 201: starts a prepared run, through the {@code ProcessBuilder}, or through {@link DescriptorSpawn} when bubblewrap
     * binds paths by descriptor; JHarness's copies of those are closed once the child has started.
     *
     * @param pipeStdin stdin as a pipe (a server), else {@code /dev/null}
     * @param merge stderr into stdout
     */
    private final java.util.Set<Process> running = java.util.concurrent.ConcurrentHashMap.newKeySet();

    private volatile boolean ended;

    /** Kills every process that runs, with its tree, and starts no other: the session is breaking off. */
    public void end() {
        ended = true;
        for (Process p : running) {
            if (p.isAlive()) {
                kill(p);
            }
        }
    }

    /** Starts a process that {@link #end} finds. */
    private Process launchKept(
            ChildSandbox.Launch launch, Path cwd, Map<String, String> env, boolean pipeStdin, boolean merge)
            throws IOException {
        Process p = launch(launch, cwd, env, pipeStdin, merge);
        running.removeIf(x -> !x.isAlive());
        running.add(p);
        if (ended) {
            // Looked at after the add, so that this or end() sees it.
            kill(p);
            throw new IOException("the session is ending");
        }
        return p;
    }

    private Process launch(
            ChildSandbox.Launch launch, Path cwd, Map<String, String> env, boolean pipeStdin, boolean merge)
            throws IOException {
        try (launch) {
            beforeStart.run();
            if (launch.byDescriptor()) {
                return DescriptorSpawn.start(
                        launch.argv(),
                        cwd,
                        env,
                        pipeStdin,
                        merge,
                        launch.descriptors().descriptors());
            }
            ProcessBuilder pb =
                    new ProcessBuilder(launch.argv()).directory(cwd.toFile()).redirectErrorStream(merge);
            if (!pipeStdin) {
                pb.redirectInput(ProcessBuilder.Redirect.from(new File("/dev/null")));
            }
            Map<String, String> e = pb.environment();
            e.clear();
            e.putAll(env);
            return pb.start();
        }
    }

    /** The characters of output returned to the model (timeouts.outputChars). */
    public int outputChars() {
        return outputChars;
    }

    public ChildSandbox sandbox() {
        return sandbox;
    }

    /** Spec 150: the folder a process runs in, relative to the workspace ("." for its root), or absolute outside it. */
    String cwdShown(Path cwd) {
        Path ws = sandbox.policy() == null ? null : sandbox.policy().workspace();
        if (ws != null) {
            Path c = cwd.toAbsolutePath().normalize();
            Path w = ws.toAbsolutePath().normalize();
            try {
                w = ws.toRealPath();
            } catch (IOException e) {
                // Keep the normalised path.
            }
            if (c.startsWith(w)) {
                String r = w.relativize(c).toString().replace('\\', '/');
                return r.isEmpty() ? "." : r;
            }
        }
        return cwd.toString();
    }

    /** Result of {@link #probe}. */
    record Probe(int exitCode, String output) {}

    /** Runs a short check (the sandbox probe) without events: argv as given, clean environment, 4 KB of output. */
    static Probe probe(List<String> argv, Path cwd, Duration timeout) {
        ProcessBuilder pb = new ProcessBuilder(argv)
                .directory(cwd.toFile())
                .redirectErrorStream(true)
                .redirectInput(ProcessBuilder.Redirect.from(new File("/dev/null")));
        pb.environment().clear();
        pb.environment().put("PATH", "/usr/bin:/bin:/usr/sbin:/sbin");
        try {
            Process p = pb.start();
            byte[] out = p.getInputStream().readNBytes(4096);
            if (!p.waitFor(timeout.toMillis(), TimeUnit.MILLISECONDS)) {
                killTree(p, argv.getFirst().equals(ChildSandbox.BWRAP.toString()), ProcessRunner::nothing);
                return new Probe(-1, "timed out");
            }
            return new Probe(p.exitValue(), new String(out, java.nio.charset.StandardCharsets.UTF_8));
        } catch (IOException e) {
            return new Probe(-1, e.getMessage());
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return new Probe(-1, "interrupted");
        }
    }

    /**
     * @param env extra environment variables on top of the clean base
     */
    public ProcessResult run(Executable exe, List<String> args, Path cwd, Duration timeout, Map<String, String> env) {
        return run(exe, args, cwd, timeout, env, ChildSandbox.Grants.NONE);
    }

    /**
     * @param grants cache folders and proxy network for build tools (D-049); {@link ChildSandbox.Grants#NONE} otherwise
     */
    public ProcessResult run(
            Executable exe,
            List<String> args,
            Path cwd,
            Duration timeout,
            Map<String, String> env,
            ChildSandbox.Grants grants) {
        return run(exe, args, cwd, timeout, env, grants, List.of());
    }

    /**
     * @param secrets values passed in {@code env} that must not show in the output or events, such as
     *     git tokens (spec 017); the proxy password is always redacted
     */
    public ProcessResult run(
            Executable exe,
            List<String> args,
            Path cwd,
            Duration timeout,
            Map<String, String> env,
            ChildSandbox.Grants grants,
            List<String> secrets) {
        return run(exe, args, cwd, timeout, env, grants, secrets, Ending.AT_ONCE);
    }

    /** As above, with how the process ends when its time runs out or the user stops it. */
    public ProcessResult run(
            Executable exe,
            List<String> args,
            Path cwd,
            Duration timeout,
            Map<String, String> env,
            ChildSandbox.Grants grants,
            List<String> secrets,
            Ending ending) {
        return run(exe, args, cwd, timeout, env, grants, secrets, ending, ProcessResult::full);
    }

    /**
     * @param shown what {@code process.completed} may hold of the output, which the caller gets whole: for a program that
     *     prints what the file policy hides
     */
    public ProcessResult run(
            Executable exe,
            List<String> args,
            Path cwd,
            Duration timeout,
            Map<String, String> env,
            ChildSandbox.Grants grants,
            Function<ProcessResult, String> shown) {
        return run(exe, args, cwd, timeout, env, grants, List.of(), Ending.AT_ONCE, shown);
    }

    /** What the event holds; nothing when that can't be told. */
    private static String forEvent(ProcessResult r, Function<ProcessResult, String> shown) {
        try {
            return shown.apply(r);
        } catch (RuntimeException e) {
            return "";
        }
    }

    private ProcessResult run(
            Executable exe,
            List<String> args,
            Path cwd,
            Duration timeout,
            Map<String, String> env,
            ChildSandbox.Grants grants,
            List<String> secrets,
            Ending ending,
            Function<ProcessResult, String> shown) {
        checkEnding(exe, ending);
        if (!sandbox.available()) {
            throw new OperationException("cannot run " + exe.name() + ": no OS sandbox (" + sandbox.reason() + ")");
        }
        checkArgs(args);
        checkEnv(env);
        try {
            exe.verify();
        } catch (OperationException ex) {
            bus.publish(
                    origin.get(),
                    "process.refused",
                    Json.object()
                            .put("executable", exe.name())
                            .put("path", exe.path().toString())
                            .put("reason", ex.getMessage()));
            throw ex;
        }
        List<String> argv = new ArrayList<>(args.size() + 1);
        argv.add(exe.launchPath().toString());
        argv.addAll(args);
        Map<String, String> childEnv = childEnv(env);
        ChildSandbox.Launch launch = prepare(exe, argv, cwd, grants, childEnv);

        var started = Json.object()
                .put("executable", exe.name())
                .put("path", exe.path().toString())
                .put("cwd", cwdShown(cwd))
                .put("sandbox", sandbox.mechanism().wire())
                .put("network", grants.network())
                .put("loopback", grants.loopback());
        if (grants.userTemp()) {
            started.put("userTemp", true);
        }
        var argsJson = started.putArray("args");
        args.forEach(argsJson::add);
        bus.publish(origin.get(), "process.started", started);

        long t0 = System.nanoTime();
        Process p;
        try {
            p = launchKept(launch, cwd, childEnv, false, true);
        } catch (IOException ex) {
            throw startFailed(exe, ex, null);
        }
        ChildSandbox.ProxyRoute route = sandbox.route();
        List<String> hidden = new ArrayList<>(secrets);
        if (route != null) {
            hidden.add(route.password());
        }
        Capture capture = new Capture(outputChars, hidden);
        Thread reader = Thread.ofVirtual().name("jharness-process-output").start(() -> capture.drain(p));
        boolean timedOut = false;
        boolean gone = true;
        try {
            if (!waiting.ended(p, args, timeout)) {
                timedOut = true;
                gone = stop(p, grants, ending);
            }
            reader.join(Duration.ofSeconds(5));
        } catch (InterruptedException ie) {
            stop(p, grants, ending);
            // Spec 103, AC-10: a process stopped by Esc is logged as stopped, with what it printed, like every other
            // end.
            long ms = (System.nanoTime() - t0) / 1_000_000;
            ProcessResult stopped = capture.result(-1, false, ms);
            bus.publish(
                    origin.get(),
                    "process.completed",
                    Json.object()
                            .put("executable", exe.name())
                            .put("exitCode", -1)
                            .put("durationMs", ms)
                            .put("timedOut", false)
                            .put("cancelled", true)
                            .put("output", forEvent(stopped, shown))
                            .put("outputTruncated", stopped.fullTruncated()));
            Thread.currentThread().interrupt();
            throw new IllegalStateException("interrupted while running " + exe.name());
        }
        int code = timedOut ? -1 : p.exitValue();
        long ms = (System.nanoTime() - t0) / 1_000_000;
        ProcessResult r = capture.result(code, timedOut, ms);
        var done = Json.object()
                .put("executable", exe.name())
                .put("exitCode", code)
                .put("durationMs", ms)
                .put("timedOut", timedOut)
                .put("output", forEvent(r, shown))
                .put("outputTruncated", r.fullTruncated());
        bus.publish(origin.get(), "process.completed", done);
        if (!gone) {
            throw new StillRunning(exe.name());
        }
        if (code != 0 && !timedOut) {
            r = r.withUnlisted(unlisted(exe, argv, cwd, grants, childEnv, r.full()));
        }
        return r;
    }

    /**
     * Spec 216 (review F1, F2 of PR #348): a run's standard output as bytes, apart from its error stream, for output that is
     * parsed ({@code git ... -z}) and must not be mixed with the program's own messages.
     *
     * @param stdout up to {@link #FULL_OUTPUT_CHARS} bytes of standard output, as written
     * @param stdoutCut whether there was more
     * @param stderr up to {@link #FULL_OUTPUT_CHARS} characters of the error stream
     */
    @SuppressWarnings("ArrayRecordComponent") // copied in and out, so no holder changes another's bytes
    public record Separate(
            int exitCode, byte[] stdout, boolean stdoutCut, String stderr, boolean timedOut, long durationMs) {

        public Separate {
            stdout = stdout.clone();
        }

        @Override
        public byte[] stdout() {
            return stdout.clone();
        }

        /** Standard output as text (invalid UTF-8 as U+FFFD), for what isn't parsed byte by byte. */
        public String text() {
            return new String(stdout, java.nio.charset.StandardCharsets.UTF_8);
        }
    }

    /**
     * Spec 216: as {@link #run(Executable, List, Path, Duration, Map, ChildSandbox.Grants)}, with standard output and the
     * error stream read apart. The events are the same: {@code process.completed}'s output is the error stream, then the
     * standard output as text.
     */
    public Separate runSeparate(
            Executable exe,
            List<String> args,
            Path cwd,
            Duration timeout,
            Map<String, String> env,
            ChildSandbox.Grants grants) {
        return runSeparate(exe, args, cwd, timeout, env, grants, Ending.AT_ONCE);
    }

    /** As above, with how the process ends when its time runs out or the user stops it. */
    public Separate runSeparate(
            Executable exe,
            List<String> args,
            Path cwd,
            Duration timeout,
            Map<String, String> env,
            ChildSandbox.Grants grants,
            Ending ending) {
        return runSeparate(exe, args, cwd, timeout, env, grants, null, ending);
    }

    /** What is kept of a streamed run's standard output, for its event. */
    private static final int STREAMED_KEPT = 65_536;

    /**
     * Spec 229: the same for output of any length. {@code each} gets all of standard output, redacted, in pieces as it
     * comes, on another thread; the result keeps only its start. There {@link Separate#stdoutCut} says that {@code each}
     * didn't get everything, or failed; otherwise that thread is done with it when this returns.
     */
    public Separate runStreamed(
            Executable exe,
            List<String> args,
            Path cwd,
            Duration timeout,
            Map<String, String> env,
            ChildSandbox.Grants grants,
            java.util.function.Consumer<byte[]> each) {
        return runStreamed(exe, args, cwd, timeout, env, grants, each, Ending.AT_ONCE);
    }

    /** As above, with how the process ends when its time runs out or the user stops it. */
    public Separate runStreamed(
            Executable exe,
            List<String> args,
            Path cwd,
            Duration timeout,
            Map<String, String> env,
            ChildSandbox.Grants grants,
            java.util.function.Consumer<byte[]> each,
            Ending ending) {
        return runSeparate(exe, args, cwd, timeout, env, grants, java.util.Objects.requireNonNull(each), ending);
    }

    private Separate runSeparate(
            Executable exe,
            List<String> args,
            Path cwd,
            Duration timeout,
            Map<String, String> env,
            ChildSandbox.Grants grants,
            java.util.function.Consumer<byte[]> each,
            Ending ending) {
        checkEnding(exe, ending);
        if (!sandbox.available()) {
            throw new OperationException("cannot run " + exe.name() + ": no OS sandbox (" + sandbox.reason() + ")");
        }
        checkArgs(args);
        checkEnv(env);
        try {
            exe.verify();
        } catch (OperationException ex) {
            bus.publish(
                    origin.get(),
                    "process.refused",
                    Json.object()
                            .put("executable", exe.name())
                            .put("path", exe.path().toString())
                            .put("reason", ex.getMessage()));
            throw ex;
        }
        List<String> argv = new ArrayList<>(args.size() + 1);
        argv.add(exe.launchPath().toString());
        argv.addAll(args);
        Map<String, String> childEnv = childEnv(env);
        ChildSandbox.Launch launch = prepare(exe, argv, cwd, grants, childEnv);
        var started = Json.object()
                .put("executable", exe.name())
                .put("path", exe.path().toString())
                .put("cwd", cwdShown(cwd))
                .put("sandbox", sandbox.mechanism().wire())
                .put("network", grants.network())
                .put("loopback", grants.loopback());
        var argsJson = started.putArray("args");
        args.forEach(argsJson::add);
        bus.publish(origin.get(), "process.started", started);
        long t0 = System.nanoTime();
        Process p;
        try {
            p = launchKept(launch, cwd, childEnv, false, false);
        } catch (IOException ex) {
            throw startFailed(exe, ex, null);
        }
        ChildSandbox.ProxyRoute route = sandbox.route();
        List<String> secrets = route == null ? List.of() : List.of(route.password());
        java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
        boolean[] outCut = {false};
        boolean[] streamed = {false};
        int keep = each == null ? FULL_OUTPUT_CHARS : STREAMED_KEPT;
        // Review R4-F2 of PR #348 (T-34, D-025): standard output is redacted as run()'s is, before the cap cuts it. It
        // is
        // read as bytes, so the redactor sees each byte as one ISO-8859-1 character and each secret as its UTF-8 bytes.
        StreamRedactor outRedactor = new StreamRedactor(secrets.stream()
                .map(x -> new String(x.getBytes(StandardCharsets.UTF_8), StandardCharsets.ISO_8859_1))
                .toList());
        Thread outReader = Thread.ofVirtual().name("jharness-process-stdout").start(() -> {
            byte[] buf = new byte[8192];
            boolean ended = false;
            try (var in = p.getInputStream()) {
                int n;
                while ((n = in.read(buf)) > 0) {
                    byte[] b = outRedactor
                            .feed(new String(buf, 0, n, StandardCharsets.ISO_8859_1))
                            .getBytes(StandardCharsets.ISO_8859_1);
                    synchronized (out) {
                        keepBytes(out, keep, outCut, b);
                    }
                    if (each != null) {
                        each.accept(b);
                    }
                }
                ended = true;
            } catch (IOException ignored) {
                // The stream closes when the process ends.
            }
            byte[] last = outRedactor.finish().getBytes(StandardCharsets.ISO_8859_1);
            if (each != null) {
                each.accept(last);
            }
            synchronized (out) {
                keepBytes(out, keep, outCut, last);
                streamed[0] = ended;
            }
        });
        Capture err = new Capture(FULL_OUTPUT_CHARS, secrets);
        Thread errReader = Thread.ofVirtual().name("jharness-process-stderr").start(() -> {
            char[] buf = new char[8192];
            try (Reader r = new InputStreamReader(p.getErrorStream(), StandardCharsets.UTF_8)) {
                int n;
                while ((n = r.read(buf)) > 0) {
                    synchronized (err) {
                        err.keep(err.redactor.feed(java.nio.CharBuffer.wrap(buf, 0, n)));
                    }
                }
            } catch (IOException ignored) {
                // The stream closes when the process ends.
            }
            synchronized (err) {
                err.keep(err.redactor.finish());
            }
        });
        boolean timedOut = false;
        boolean gone = true;
        try {
            if (!waiting.ended(p, args, timeout)) {
                timedOut = true;
                gone = stop(p, grants, ending);
            }
            outReader.join(Duration.ofSeconds(5));
            errReader.join(Duration.ofSeconds(5));
        } catch (InterruptedException ie) {
            stop(p, grants, ending);
            bus.publish(
                    origin.get(),
                    "process.completed",
                    Json.object()
                            .put("executable", exe.name())
                            .put("exitCode", -1)
                            .put("durationMs", (System.nanoTime() - t0) / 1_000_000)
                            .put("timedOut", false)
                            .put("cancelled", true)
                            .put("output", "")
                            .put("outputTruncated", false));
            Thread.currentThread().interrupt();
            throw new IllegalStateException("interrupted while running " + exe.name());
        }
        int code = timedOut ? -1 : p.exitValue();
        long ms = (System.nanoTime() - t0) / 1_000_000;
        byte[] bytes;
        boolean cut;
        boolean all;
        synchronized (out) {
            bytes = out.toByteArray();
            cut = outCut[0];
            all = streamed[0];
        }
        String errText;
        synchronized (err) {
            errText = err.result(code, timedOut, ms).full();
        }
        String shown = errText + new String(bytes, StandardCharsets.UTF_8);
        bus.publish(
                origin.get(),
                "process.completed",
                Json.object()
                        .put("executable", exe.name())
                        .put("exitCode", code)
                        .put("durationMs", ms)
                        .put("timedOut", timedOut)
                        .put(
                                "output",
                                shown.length() > FULL_OUTPUT_CHARS ? shown.substring(0, FULL_OUTPUT_CHARS) : shown)
                        .put("outputTruncated", cut || shown.length() > FULL_OUTPUT_CHARS));
        if (!gone) {
            throw new StillRunning(exe.name());
        }
        return new Separate(code, bytes, each == null ? cut : !all, errText, timedOut, ms);
    }

    /** Spec 216: redacted standard output, kept up to {@code most} bytes. */
    private static void keepBytes(java.io.ByteArrayOutputStream out, int most, boolean[] cut, byte[] b) {
        int room = most - out.size();
        if (b.length > room) {
            cut[0] = true;
        }
        out.write(b, 0, Math.max(0, Math.min(room, b.length)));
    }

    /** The clean environment every child starts with: a short {@code PATH}, the home, UTF-8, then the run's and the sandbox's. */
    private Map<String, String> childEnv(Map<String, String> env) {
        Map<String, String> e = new java.util.LinkedHashMap<>();
        e.put("PATH", "/usr/bin:/bin:/usr/sbin:/sbin");
        String home = System.getProperty("user.home");
        if (home != null) {
            e.put("HOME", home);
        }
        e.put("LANG", "C.UTF-8");
        e.put("LC_ALL", "C.UTF-8");
        e.putAll(env);
        e.putAll(sandbox.env());
        return e;
    }

    /**
     * Spec 197 (D-227): the paths a failed run's output names that its child's root doesn't hold, in a
     * {@code process.unlisted} event so the user sees which folder to add to {@code processes.readable}.
     */
    private List<String> unlisted(
            Executable exe,
            List<String> argv,
            Path cwd,
            ChildSandbox.Grants grants,
            Map<String, String> env,
            String output) {
        List<String> u;
        try {
            u = sandbox.unlisted(argv, cwd, grants, env, output);
        } catch (RuntimeException ex) {
            return List.of();
        }
        if (!u.isEmpty()) {
            var ev = Json.object().put("executable", exe.name()).put("setting", "processes.readable");
            var paths = ev.putArray("paths");
            u.forEach(paths::add);
            bus.publish(origin.get(), "process.unlisted", ev);
        }
        return u;
    }

    /**
     * A long-running child with its stdin and stdout as pipes, such as a stdio MCP server (spec 037, D-076);
     * stderr keeps its last 4 KB for error messages.
     */
    public final class Live implements AutoCloseable {
        private final Process process;
        private final String name;
        private final StringBuilder err = new StringBuilder();
        private final long t0 = System.nanoTime();
        private final Thread errReader;
        private final boolean wrapped;
        private boolean closed;
        /** Spec 197: names the folders a failed server's stderr points at outside its root ({@code process.unlisted}). */
        private java.util.function.Consumer<String> unlisted = err -> {};
        /** What its sandbox hides from it, fixed when it started. */
        private java.util.function.Predicate<Path> hides = f -> false;

        Live(Process process, String name) {
            this(process, name, false, List.of());
        }

        /**
         * {@code wrapped}: the process is the bubblewrap that runs the program, as every {@link #start} on Linux gives.
         * {@code secrets} never show in {@link #stderr()}, which start errors quote (spec 193): the proxy password above all,
         * since MCP and language servers get it in their proxy URL.
         */
        Live(Process process, String name, boolean wrapped, List<String> secrets) {
            this.process = process;
            this.name = name;
            this.wrapped = wrapped;
            StreamRedactor redactor = new StreamRedactor(secrets);
            errReader = Thread.ofPlatform().daemon().name("stderr-" + name).start(() -> {
                char[] b = new char[1024];
                try (Reader in = new InputStreamReader(process.getErrorStream(), StandardCharsets.UTF_8)) {
                    int n;
                    while ((n = in.read(b)) > 0) {
                        keepErr(redactor.feed(java.nio.CharBuffer.wrap(b, 0, n)));
                    }
                } catch (IOException e) {
                    // The process ended.
                }
                keepErr(redactor.finish());
            });
        }

        /** The last 4 KB, cut only after secrets were replaced. */
        private void keepErr(String s) {
            synchronized (err) {
                err.append(s);
                if (err.length() > 4096) {
                    err.delete(0, err.length() - 4096);
                }
            }
        }

        public java.io.OutputStream stdin() {
            return process.getOutputStream();
        }

        public java.io.InputStream stdout() {
            return process.getInputStream();
        }

        public boolean alive() {
            return process.isAlive();
        }

        /** Spec 166: the process, for watching its tree's memory and CPU time; never for starting or signalling another. */
        public ProcessHandle handle() {
            return process.toHandle();
        }

        /**
         * Spec 225: whether the OS sandbox this process runs in hides {@code file} from it, so the host doesn't hand it the
         * content either. What its sandbox was built with when it started: the same for as long as it runs.
         */
        public boolean hides(Path file) {
            return hides.test(file);
        }

        /** The last 4 KB the process wrote to stderr. */
        public String stderr() {
            synchronized (err) {
                return err.toString();
            }
        }

        /**
         * Waits up to {@code timeout} for the process to end and for its stderr to be read to the end (spec 153).
         *
         * @return its exit code (128 + N when signal N killed it), or -1 if it is still running
         */
        public int awaitExit(java.time.Duration timeout) {
            long end = System.nanoTime() + timeout.toNanos();
            try {
                if (!process.waitFor(timeout.toNanos(), TimeUnit.NANOSECONDS)) {
                    return -1;
                }
                errReader.join(java.time.Duration.ofNanos(Math.max(1, end - System.nanoTime())));
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return process.isAlive() ? -1 : process.exitValue();
            }
            return process.exitValue();
        }

        /** Stops the process if it still runs and records its end in {@code process.completed}, once. */
        @Override
        public void close() {
            synchronized (this) {
                if (closed) {
                    return;
                }
                closed = true;
            }
            boolean ended = !process.isAlive();
            if (process.isAlive()) {
                killTree(process, wrapped, ProcessRunner::nothing);
            }
            if (ended && process.exitValue() != 0) {
                // It ended by itself, failing: an MCP or language server that couldn't start, perhaps for a folder its
                // root lacks.
                unlisted.accept(stderr());
            }
            bus.publish(
                    origin.get(),
                    "process.completed",
                    Json.object()
                            .put("executable", name)
                            .put("exitCode", process.isAlive() ? -1 : process.exitValue())
                            .put("durationMs", (System.nanoTime() - t0) / 1_000_000)
                            .put("timedOut", false)
                            .put("output", "")
                            .put("outputTruncated", false));
        }
    }

    /** Starts {@code exe} in the OS sandbox with pipes, for a process that keeps running (spec 037). */
    public Live start(
            Executable exe, List<String> args, Path cwd, Map<String, String> env, ChildSandbox.Grants grants) {
        return start(exe, args, cwd, env, grants, List.of());
    }

    /**
     * @param secrets values passed in {@code env} that must never show in the process's stderr, such as an MCP server's
     *     secret variables (review R4, spec 193); the proxy password always is
     */
    public Live start(
            Executable exe,
            List<String> args,
            Path cwd,
            Map<String, String> env,
            ChildSandbox.Grants grants,
            List<String> secrets) {
        if (!sandbox.available()) {
            throw new OperationException("cannot run " + exe.name() + ": no OS sandbox (" + sandbox.reason() + ")");
        }
        checkArgs(args);
        checkEnv(env);
        exe.verify();
        List<String> argv = new ArrayList<>(args.size() + 1);
        argv.add(exe.launchPath().toString());
        argv.addAll(args);
        Map<String, String> childEnv = childEnv(env);
        ChildSandbox.Launch launch = prepare(exe, argv, cwd, grants, childEnv);
        var started = Json.object()
                .put("executable", exe.name())
                .put("path", exe.path().toString())
                .put("cwd", cwdShown(cwd))
                .put("sandbox", sandbox.mechanism().wire())
                .put("network", grants.network())
                .put("loopback", grants.loopback());
        if (grants.userTemp()) {
            started.put("userTemp", true);
        }
        var argsJson = started.putArray("args");
        args.forEach(argsJson::add);
        bus.publish(origin.get(), "process.started", started);
        ChildSandbox.ProxyRoute route = sandbox.route();
        try {
            List<String> hidden = new ArrayList<>(secrets);
            if (route != null) {
                hidden.add(route.password());
            }
            Live live =
                    new Live(launchKept(launch, cwd, childEnv, true, false), exe.name(), wrapsInBubblewrap(), hidden);
            live.hides = launch.hidden().hides();
            live.unlisted = err -> {
                var _ = unlisted(exe, argv, cwd, grants, childEnv, err);
            };
            return live;
        } catch (IOException ex) {
            throw startFailed(exe, ex, null);
        }
    }

    /**
     * Spec 092: a child that keeps running in the background, such as a dev server. Its stdout and stderr go into one buffer
     * that keeps the latest {@code keepChars} characters, with secrets replaced as they arrive; stdin is empty. When it ends,
     * by itself or by {@link #stop()}, {@code process.completed} carries its id as {@code process}, and {@code onExit} runs.
     */
    public final class Background {
        private final Process process;
        private final int keepChars;
        private final StreamRedactor redactor;
        private final StringBuilder out = new StringBuilder();
        private final long t0 = System.nanoTime();
        private long dropped;
        private volatile boolean stopped;
        private volatile Integer exitCode;
        private final Thread reader;
        private final java.util.concurrent.CompletableFuture<Void> ended;
        private final int serves;

        Background(
                Process process,
                String id,
                String name,
                int keepChars,
                List<String> secrets,
                Origin by,
                int serves,
                Served served,
                java.util.function.Consumer<Background> onExit) {
            this.process = process;
            this.serves = serves;
            this.keepChars = keepChars;
            // A secret split across two reads is replaced once whole, before the buffer drops its oldest characters
            // (spec 193).
            this.redactor = new StreamRedactor(secrets);
            this.reader = Thread.ofPlatform().daemon().name("process-" + id).start(this::drain);
            this.ended = process.onExit().thenRun(() -> {
                try {
                    reader.join(Duration.ofSeconds(5));
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
                exitCode = stopped ? -1 : process.exitValue();
                if (served != null) {
                    served.close();
                }
                // Under the agent that started it, whichever turn is running now.
                bus.publish(
                        by,
                        "process.completed",
                        Json.object()
                                .put("executable", name)
                                .put("process", id)
                                .put("exitCode", exitCode)
                                .put("durationMs", durationMs())
                                .put("timedOut", false)
                                .put("stopped", stopped)
                                .put("output", tail(FULL_OUTPUT_CHARS))
                                .put("outputTruncated", total() > FULL_OUTPUT_CHARS));
                if (onExit != null) {
                    onExit.accept(this);
                }
            });
        }

        private void drain() {
            char[] buf = new char[8192];
            try (Reader r = new InputStreamReader(process.getInputStream(), StandardCharsets.UTF_8)) {
                int n;
                while ((n = r.read(buf)) > 0) {
                    append(new String(buf, 0, n), false);
                }
            } catch (IOException ignored) {
                // The stream closes when the process ends.
            }
            append("", true);
        }

        private synchronized void append(String text, boolean end) {
            out.append(end ? redactor.finish() : redactor.feed(text));
            if (out.length() > keepChars + keepChars / 2) {
                int cut = out.length() - keepChars;
                out.delete(0, cut);
                dropped += cut;
            }
        }

        public boolean alive() {
            return process.isAlive();
        }

        /** The exit code once it ended (-1 when stopped), else null. */
        public Integer exitCode() {
            return exitCode;
        }

        public boolean stopped() {
            return stopped;
        }

        /** The port it serves on the user's computer (spec 093), or 0. */
        public int serves() {
            return serves;
        }

        public long durationMs() {
            return (System.nanoTime() - t0) / 1_000_000;
        }

        /** Every character it printed so far, including those no longer kept. */
        public synchronized long total() {
            return dropped + out.length();
        }

        /** The offset of the first character still kept. */
        public synchronized long first() {
            return dropped;
        }

        /** Up to {@code max} characters from offset {@code from}, or from the first one kept if that is later. */
        public synchronized String read(long from, int max) {
            long start = Math.max(from, dropped);
            int a = (int) Math.min(out.length(), start - dropped);
            int b = (int) Math.min(out.length(), (long) a + max);
            return out.substring(a, b);
        }

        /** The last {@code max} characters. */
        public synchronized String tail(int max) {
            return out.substring(Math.max(0, out.length() - max));
        }

        /** Stops it and every process it started; returns once it ended. */
        public void stop() {
            if (process.isAlive()) {
                stopped = true;
                kill(process);
            }
            ended.join();
        }
    }

    /**
     * Spec 092: starts {@code exe} in the OS sandbox in the background, as {@link #run} would run it, and returns at once.
     *
     * @param keepChars characters of output kept, the latest
     * @param onExit runs once when it ended, by itself or stopped; may be null
     */
    public Background startBackground(
            String id,
            Executable exe,
            List<String> args,
            Path cwd,
            Map<String, String> env,
            ChildSandbox.Grants grants,
            int keepChars,
            java.util.function.Consumer<Background> onExit) {
        if (!sandbox.available()) {
            throw new OperationException("cannot run " + exe.name() + ": no OS sandbox (" + sandbox.reason() + ")");
        }
        checkArgs(args);
        checkEnv(env);
        try {
            exe.verify();
        } catch (OperationException ex) {
            bus.publish(
                    origin.get(),
                    "process.refused",
                    Json.object()
                            .put("executable", exe.name())
                            .put("path", exe.path().toString())
                            .put("reason", ex.getMessage()));
            throw ex;
        }
        List<String> argv = new ArrayList<>(args.size() + 1);
        argv.add(exe.launchPath().toString());
        argv.addAll(args);
        // Spec 093: a served port is checked, and on Linux listened on, before anything starts.
        Served served = serve(grants);
        ChildSandbox.Grants g = served == null ? grants : served.grants();
        Map<String, String> childEnv = childEnv(env);
        ChildSandbox.Launch launch;
        try {
            launch = prepare(exe, argv, cwd, g, childEnv);
        } catch (RuntimeException ex) {
            if (served != null) {
                served.close();
            }
            throw ex;
        }
        var started = Json.object()
                .put("executable", exe.name())
                .put("path", exe.path().toString())
                .put("cwd", cwdShown(cwd))
                .put("sandbox", sandbox.mechanism().wire())
                .put("network", grants.network())
                .put("loopback", grants.loopback())
                .put("process", id)
                .put("background", true);
        if (grants.userTemp()) {
            started.put("userTemp", true);
        }
        if (grants.serves() != 0) {
            started.put("serves", grants.serves());
        }
        var argsJson = started.putArray("args");
        args.forEach(argsJson::add);
        Origin by = origin.get();
        bus.publish(by, "process.started", started);
        Process p;
        try {
            p = launchKept(launch, cwd, childEnv, false, true);
        } catch (IOException ex) {
            if (served != null) {
                served.close();
            }
            throw startFailed(exe, ex, id);
        }
        ChildSandbox.ProxyRoute route = sandbox.route();
        List<String> hidden = route == null ? List.of() : List.of(route.password());
        return new Background(p, id, exe.name(), keepChars, hidden, by, grants.serves(), served, onExit);
    }

    /** Spec 093: a served port's grants, and on Linux the listener and the socket's folder, closed when the process ends. */
    record Served(ChildSandbox.Grants grants, PortForward forward, Path dir) {

        void close() {
            if (forward != null) {
                forward.close();
            }
            if (dir != null) {
                try (var files = Files.list(dir)) {
                    for (Path f : files.toList()) {
                        Files.deleteIfExists(f);
                    }
                    Files.deleteIfExists(dir);
                } catch (IOException e) {
                    // the session's folder goes at its end anyway
                }
            }
        }
    }

    private Served serve(ChildSandbox.Grants grants) {
        int port = grants.serves();
        if (port == 0) {
            return null;
        }
        if (sandbox.mechanism() != ChildSandbox.Mechanism.BUBBLEWRAP) {
            PortForward.checkFree(port);
            return new Served(grants, null, null);
        }
        Path dir;
        try {
            dir = Files.createTempDirectory(sandbox.policy().tmp().getParent(), "serve-");
        } catch (IOException e) {
            throw new UncheckedIOException("cannot create a folder for the served port: " + e.getMessage(), e);
        }
        Path sock = dir.resolve("s");
        try {
            return new Served(grants.serving(port, sock), PortForward.open(port, sock), dir);
        } catch (RuntimeException e) {
            new Served(grants, null, dir).close();
            throw e;
        }
    }

    /** Runs of a process whose proxy connection the sandbox refused, first run included (spec 019, D-057). */
    public static final int PROXY_ATTEMPTS = 3;

    /** A retry starts only if at least this much of the call's timeout is left. */
    static final Duration MIN_RETRY_TIME = Duration.ofSeconds(1);

    /** One run of the process with the time it may take. */
    @FunctionalInterface
    public interface Attempt {
        ProcessResult run(Duration timeout);
    }

    /**
     * Runs {@code attempt} and runs it again, up to {@link #PROXY_ATTEMPTS} times in all, while it fails
     * and {@code refused} says the sandbox refused its connection to the proxy port. Seatbelt does this
     * now and then on macOS (spec 019). All runs share {@code timeout}; a run that timed out or succeeded
     * is never repeated. Each retry emits {@code process.retried}.
     */
    public ProcessResult retryingProxyRefusals(
            String executable, Duration timeout, java.util.function.Predicate<ProcessResult> refused, Attempt attempt) {
        long deadline = System.nanoTime() + timeout.toNanos();
        ProcessResult r = attempt.run(timeout);
        for (int n = 2; n <= PROXY_ATTEMPTS; n++) {
            if (r.exitCode() == 0 || r.timedOut() || !refused.test(r)) {
                break;
            }
            Duration left = Duration.ofNanos(deadline - System.nanoTime());
            if (left.compareTo(MIN_RETRY_TIME) < 0) {
                break;
            }
            bus.publish(
                    origin.get(),
                    "process.retried",
                    Json.object()
                            .put("executable", executable)
                            .put("attempt", n)
                            .put("attempts", PROXY_ATTEMPTS)
                            .put("reason", "proxy-connect-refused")
                            .put("remainingMs", left.toMillis()));
            r = attempt.run(left);
        }
        return r;
    }

    /**
     * Whether a build tool's output shows the sandbox refusing its connection to the proxy port: one line
     * with {@code EPERM} or "Operation not permitted" and {@code 127.0.0.1:<port>}, {@code localhost:<port>}
     * or {@code 127.0.0.1 port <port>}. npm prints {@code connect EPERM 127.0.0.1:<port>}; Maven and Gradle
     * print {@code Connect to 127.0.0.1:<port> [/127.0.0.1] failed: Operation not permitted}.
     */
    public static boolean proxyRefused(String output, int port) {
        java.util.regex.Pattern at =
                java.util.regex.Pattern.compile("(?:127\\.0\\.0\\.1|localhost)(?::| port )" + port + "(?![0-9])");
        for (String line : output.split("\n")) {
            if (PERMISSION.matcher(line).find() && at.matcher(line).find()) {
                return true;
            }
        }
        return false;
    }

    private static final java.util.regex.Pattern PERMISSION =
            java.util.regex.Pattern.compile("EPERM|operation not permitted", java.util.regex.Pattern.CASE_INSENSITIVE);

    /** Argument limits (spec 015, AC-07); Linux caps one argument at 128 KiB. */
    static final int MAX_ARGS = 4096;

    static final int MAX_ARG_BYTES = 131_072;
    static final int MAX_TOTAL_BYTES = 1 << 20;

    /**
     * The only variables a caller may add to the clean base of {@code PATH}, {@code HOME}, {@code LANG},
     * {@code LC_ALL} and the sandbox's {@code TMPDIR} (spec 015, AC-06).
     */
    static final Set<String> ENV_NAMES = Set.of(
            "PATH",
            "JAVA_HOME",
            "JAVA_TOOL_OPTIONS",
            "GIT_CONFIG_NOSYSTEM",
            "GIT_TERMINAL_PROMPT",
            "GIT_OPTIONAL_LOCKS",
            "GIT_WORK_TREE",
            "GIT_ASKPASS",
            "GIT_CONFIG_COUNT",
            "npm_config_offline",
            "npm_config_proxy",
            "npm_config_https_proxy",
            "npm_config_update_notifier",
            "npm_config_fund",
            "npm_config_audit",
            "npm_config_color",
            "npm_config_progress",
            "YARN_HTTP_PROXY",
            "YARN_HTTPS_PROXY",
            "pnpm_config_proxy",
            "pnpm_config_https_proxy",
            "XDG_RUNTIME_DIR",
            "HTTP_PROXY",
            "HTTPS_PROXY",
            "http_proxy",
            "https_proxy",
            "NO_PROXY",
            "no_proxy");

    /** {@code GIT_CONFIG_KEY_<n>} and {@code GIT_CONFIG_VALUE_<n>}: how git gets the proxy without argv (spec 017). */
    static final java.util.regex.Pattern GIT_CONFIG_ENTRY =
            java.util.regex.Pattern.compile("GIT_CONFIG_(KEY|VALUE)_[0-9]{1,2}");

    private static void checkEnding(Executable exe, Ending ending) {
        if (ending == Ending.ASK_FIRST && !exe.name().equals("git")) {
            throw new IllegalArgumentException("only git is asked to end before it is killed, not " + exe.name());
        }
    }

    static void checkArgs(List<String> args) {
        if (args.size() > MAX_ARGS) {
            throw new IllegalArgumentException("too many arguments: " + args.size() + " (at most " + MAX_ARGS + ")");
        }
        long total = 0;
        for (String a : args) {
            if (a == null || a.indexOf('\0') >= 0) {
                throw new IllegalArgumentException("argument contains a NUL character");
            }
            int bytes = a.getBytes(StandardCharsets.UTF_8).length;
            if (bytes > MAX_ARG_BYTES) {
                throw new IllegalArgumentException(
                        "argument too long: " + bytes + " bytes (at most " + MAX_ARG_BYTES + ")");
            }
            total += bytes;
        }
        if (total > MAX_TOTAL_BYTES) {
            throw new IllegalArgumentException(
                    "arguments too long: " + total + " bytes (at most " + MAX_TOTAL_BYTES + ")");
        }
    }

    static void checkEnv(Map<String, String> env) {
        for (Map.Entry<String, String> v : env.entrySet()) {
            if (!ENV_NAMES.contains(v.getKey())
                    && !GIT_CONFIG_ENTRY.matcher(v.getKey()).matches()
                    && !ToolDefinition.envNameAllowed(v.getKey())) {
                throw new IllegalArgumentException(
                        "environment variable " + v.getKey() + " is not one JHarness passes to processes");
            }
            if (v.getValue() == null || v.getValue().indexOf('\0') >= 0) {
                throw new IllegalArgumentException(
                        "environment variable " + v.getKey() + " has no value or a NUL character");
            }
        }
    }

    /**
     * Spec 163: a child that could not start (its folder deleted under the agent, say) still ends its {@code process.started}
     * with a {@code process.completed}, which says why.
     */
    private UncheckedIOException startFailed(Executable exe, IOException ex, String background) {
        String why = "cannot start " + exe.name() + ": " + ex.getMessage();
        var done = Json.object();
        if (background != null) {
            done.put("process", background);
        }
        done.put("executable", exe.name())
                .put("exitCode", -1)
                .put("durationMs", 0)
                .put("timedOut", false)
                .put("output", "")
                .put("outputTruncated", false)
                .put("error", why);
        bus.publish(origin.get(), "process.completed", done);
        return new UncheckedIOException(why, ex);
    }

    /** How long a git that was asked to end may take before it is killed. */
    static final Duration ASKED = Duration.ofSeconds(2);

    /** How long a killed git may take to be gone. */
    private static final Duration GONE = Duration.ofSeconds(5);

    /** How long a kill waits for bubblewrap to start its sandbox child before it kills what there is. */
    static final Duration WRAPPER_START = Duration.ofSeconds(2);

    /** What a kill runs between its snapshot and its signals, outside tests. */
    private static void nothing() {}

    private boolean wrapsInBubblewrap() {
        return sandbox.mechanism() == ChildSandbox.Mechanism.BUBBLEWRAP;
    }

    /** A git that was killed and hasn't gone (it waits for a disk that doesn't answer, say): what it leaves can't be told. */
    static final class StillRunning extends OperationException {
        private static final long serialVersionUID = 1L;

        StillRunning(String name) {
            super(name
                    + " ran out of time and hasn't ended even though it was killed, so what it leaves isn't known yet");
        }
    }

    /** Stops a run whose time is out, or that the user stopped; whether all of it is known to be gone. */
    private boolean stop(Process p, ChildSandbox.Grants grants, Ending ending) {
        if (ending == Ending.ASK_FIRST) {
            return askThenKill(p, wrapsInBubblewrap(), sandbox.wrappers(grants), ASKED, GONE);
        }
        kill(p);
        return true;
    }

    /**
     * Asks the program in {@code p} to end, kills what is left after {@code asking} at most, and waits until all of it is gone,
     * so that the caller may read what it left. An interrupt doesn't cut this short and is kept.
     *
     * <p>Only the program itself is asked. Bubblewrap, or the first process inside it, would end at once and take the
     * program with it before that has cleaned up; so would the bridge. A program that is only about to start is waited for,
     * as one that starts between a look at the processes and a kill would leave its files behind after all.
     *
     * @param wrappers how many processes are between {@code p} and the program ({@link ChildSandbox#wrappers})
     * @param going how long the killed ones may take to be gone
     * @return whether they are
     */
    static boolean askThenKill(Process p, boolean wrapper, int wrappers, Duration asking, Duration going) {
        long end = System.nanoTime() + asking.toNanos();
        java.util.Set<ProcessHandle> all = new java.util.LinkedHashSet<>();
        boolean asked = false;
        boolean interrupted = false;
        while (p.isAlive() && System.nanoTime() < end) {
            p.descendants().forEach(all::add);
            if (!asked) {
                List<ProcessHandle> program = below(p, wrappers);
                program.forEach(ProcessHandle::destroy);
                asked = !program.isEmpty();
            }
            interrupted |= !pause(asked ? 5 : 1);
        }
        if (p.isAlive()) {
            p.descendants().forEach(all::add);
            interrupted |= Thread.interrupted();
            killTree(p, wrapper, ProcessRunner::nothing);
        }
        // Where no process namespace ends them, those the program started outlive it.
        all.forEach(ProcessHandle::destroyForcibly);
        interrupted |= Thread.interrupted();
        end = System.nanoTime() + going.toNanos();
        boolean gone = false;
        while (!gone && System.nanoTime() < end) {
            gone = !p.isAlive() && all.stream().noneMatch(ProcessRunner::runs);
            if (!gone) {
                interrupted |= !pause(5);
            }
        }
        if (interrupted) {
            Thread.currentThread().interrupt();
        }
        return gone;
    }

    /** The processes that many steps below {@code p}. */
    private static List<ProcessHandle> below(Process p, int steps) {
        if (steps == 0) {
            return List.of(p.toHandle());
        }
        List<ProcessHandle> level = p.children().toList();
        for (int i = 1; i < steps; i++) {
            level = level.stream().flatMap(ProcessHandle::children).toList();
        }
        return level;
    }

    /** Whether the process may still do something. One that ended stays listed until its parent has asked for its end. */
    private static boolean runs(ProcessHandle h) {
        if (!h.isAlive()) {
            return false;
        }
        try {
            // "PID (NAME) STATE ..."; the name may hold anything.
            String stat =
                    Files.readString(Path.of("/proc", Long.toString(h.pid()), "stat"), StandardCharsets.ISO_8859_1);
            int name = stat.lastIndexOf(") ");
            return name < 0 || "ZX".indexOf(stat.charAt(name + 2)) < 0;
        } catch (IOException e) {
            // No /proc here (macOS), or it is gone by now.
            return h.isAlive();
        }
    }

    /** Whether the pause wasn't interrupted. */
    private static boolean pause(long ms) {
        try {
            Thread.sleep(ms);
            return true;
        } catch (InterruptedException e) {
            return false;
        }
    }

    /** Kills {@code p}, started through this runner's sandbox, and everything it started. */
    private void kill(Process p) {
        killTree(p, wrapsInBubblewrap(), ProcessRunner::nothing);
    }

    /**
     * Kills every descendant first (they would be re-parented once the parent dies), then the process.
     *
     * <p>A bubblewrap root ({@code wrapper}) clones its sandbox child once, shortly after it starts, and that child sets
     * no parent-death signal until its setup is done. A kill whose snapshot (a walk of /proc that takes milliseconds) missed
     * the fresh child left it running with nothing to stop it, and the sandboxed program ran to its end. So the
     * kill first waits, up to {@link #WRAPPER_START}, for the root to have its child or to end. That child is the pid
     * namespace's first process: killing it kills every process in the sandbox, and the root clones no other.
     *
     * @param afterLook runs between the snapshot of the tree and the kill; tests use it to widen that window
     */
    static void killTree(Process p, boolean wrapper, Runnable afterLook) {
        boolean interrupted = false;
        if (wrapper) {
            long end = System.nanoTime() + WRAPPER_START.toNanos();
            while (p.isAlive() && p.children().findAny().isEmpty() && System.nanoTime() < end) {
                try {
                    Thread.sleep(1);
                } catch (InterruptedException e) {
                    interrupted = true;
                }
            }
        }
        List<ProcessHandle> tree = p.descendants().toList();
        afterLook.run();
        tree.forEach(ProcessHandle::destroyForcibly);
        p.destroyForcibly();
        try {
            p.waitFor(5, TimeUnit.SECONDS);
        } catch (InterruptedException e) {
            interrupted = true;
        }
        if (interrupted) {
            Thread.currentThread().interrupt();
        }
    }

    /**
     * Keeps the first {@link #FULL_OUTPUT_CHARS} characters and a sliding tail of {@code tailChars}. Secrets are replaced as the
     * output arrives, before either cut (spec 193, D-225): a secret across a cut leaves no prefix at the end of the full output
     * and no suffix at the start of the tail. Sizes and the truncated flags count the redacted output.
     */
    private static final class Capture {
        private final int tailChars;
        private final StringBuilder full = new StringBuilder();
        private final StringBuilder tail = new StringBuilder();
        /** Secrets reach children through the environment, and JVMs echo them ("Picked up ..."). */
        private final StreamRedactor redactor;

        private long total;

        Capture(int tailChars, List<String> secrets) {
            this.tailChars = tailChars;
            this.redactor = new StreamRedactor(secrets);
        }

        void drain(Process p) {
            char[] buf = new char[8192];
            try (Reader r = new InputStreamReader(p.getInputStream(), StandardCharsets.UTF_8)) {
                int n;
                while ((n = r.read(buf)) > 0) {
                    synchronized (this) {
                        keep(redactor.feed(java.nio.CharBuffer.wrap(buf, 0, n)));
                    }
                }
            } catch (IOException ignored) {
                // The stream closes when the process is killed.
            }
            synchronized (this) {
                keep(redactor.finish());
            }
        }

        /** Redacted text only. What still waits in the redactor when a result is taken early is left out: it may be a secret's start. */
        private void keep(String s) {
            int n = s.length();
            total += n;
            int room = FULL_OUTPUT_CHARS - full.length();
            if (room > 0) {
                full.append(s, 0, Math.min(room, n));
            }
            tail.append(s);
            if (tail.length() > 2 * tailChars) {
                tail.delete(0, tail.length() - tailChars);
            }
        }

        synchronized ProcessResult result(int code, boolean timedOut, long ms) {
            boolean cut = total > tailChars;
            String t = cut ? tail.substring(tail.length() - tailChars) : tail.toString();
            return new ProcessResult(code, t, cut, full.toString(), total > FULL_OUTPUT_CHARS, timedOut, ms);
        }
    }
}
