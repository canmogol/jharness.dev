package dev.jharness.process;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;
import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.function.Supplier;

/**
 * The local reviewer's model process (spec 075, AC-04, AC-05): {@code jharness-model-helper serve}, started through
 * {@link ProcessRunner} in the child sandbox with no network, the kernel cache as its only writable folder.
 *
 * <p>{@link #start} loads it in the background, so the 2 s load overlaps the session's start. A review that comes while it
 * loads waits for the load (up to {@link #LOAD_WAIT}); its own timeout then bounds the answer. Requests go one at a time, each with an {@code id} the helper echoes, so an answer that
 * arrives after its review gave up is dropped instead of answering the next one. If the helper stops, the next review
 * starts it once more; after a second stop, reviews fail and follow {@code onError}.
 *
 * <p>Spec 153: a review that times out restarts the helper, which would otherwise go on computing the abandoned request
 * while the next ones wait behind it and time out too. These restarts don't count against {@link #MAX_RESTARTS}, which
 * is for a helper that stops on its own. The next review waits for the reload as for a load, and says so in its wait.
 * After each load, two short calibration reviews measure how fast this machine answers, and {@link #budget()} says how
 * much request text fits in about 3 s ({@link ReviewBudget}). They run only while no review waits, so a review that
 * comes during them waits at most for the one running.
 */
// The queue's identity says which start a reader or a launch belongs to, so `lines != q` compares references on
// purpose.
@SuppressWarnings("ReferenceEquality")
public final class ModelHelper implements AutoCloseable {

    /** How long the first line, the load result, may take. */
    static final Duration LOAD_TIMEOUT = Duration.ofMinutes(2);
    /** How long a review waits for the model to finish loading, before its own timeout starts. */
    static final Duration LOAD_WAIT = Duration.ofSeconds(30);
    /** Restarts after the helper stopped on its own or failed to load; one. Restarts after a timeout don't count. */
    static final int MAX_RESTARTS = 1;
    /** How long a stopped helper gets to report its exit code. */
    static final Duration EXIT_WAIT = Duration.ofSeconds(2);
    /** The most of a stopped helper's stderr a failure keeps: its last {@link #STDERR_LINES} lines. */
    static final int STDERR_CHARS = 1_000;

    static final int STDERR_LINES = 5;
    static final int STDERR_LINE_CHARS = 300;
    /** A calibration review that takes longer gives up: the helper restarts and the budget stays at the floor. */
    static final Duration CALIBRATION_TIMEOUT = Duration.ofSeconds(20);

    enum State {
        IDLE,
        LOADING,
        READY,
        FAILED,
        CLOSED
    }

    /** Starts the process; tests replace it with a fake. */
    @FunctionalInterface
    public interface Launcher {
        ProcessRunner.Live launch(List<String> args);
    }

    private final Launcher launcher;
    private final List<String> args;
    private final EventBus bus;
    private final Supplier<Origin> origin;
    private final Object lock = new Object();
    private final boolean calibrates;
    /** Reviews in {@link #ask}: calibration waits while there are any. */
    private final java.util.concurrent.atomic.AtomicInteger pending = new java.util.concurrent.atomic.AtomicInteger();

    private volatile ReviewBudget budget = ReviewBudget.UNCALIBRATED;
    private boolean calibrating;
    private boolean skipCalibration;

    private State state = State.IDLE;
    private String failure;
    private int restartsAfterStop;
    private long nextId;
    private ProcessRunner.Live live;
    private OutputStream stdin;
    private BlockingQueue<String> lines;

    /**
     * @param weights Laya's file, as {@code jharness models pull laya} wrote it
     * @param kernelCache the folder the helper unpacks its Rust kernel into, and the only one it may write to
     */
    public static ModelHelper of(
            ProcessRunner runner,
            Executable exe,
            Path weights,
            Path kernelCache,
            Path cwd,
            EventBus bus,
            Supplier<Origin> origin) {
        Launcher l = a -> {
            try {
                // The sandbox binds it, so it must exist first.
                java.nio.file.Files.createDirectories(kernelCache);
            } catch (IOException e) {
                throw new OperationException("cannot create " + kernelCache + ": " + e.getMessage());
            }
            return runner.start(exe, a, cwd, Map.of(), grants(kernelCache));
        };
        return new ModelHelper(
                l,
                List.of("serve", "--weights", weights.toString(), "--kernel-cache", kernelCache.toString()),
                bus,
                origin);
    }

    /**
     * No network; the kernel cache is the only folder it may write to besides the session's temp folder (AC-04). On macOS
     * it may open POSIX semaphores, which a native image's signal dispatcher needs. Spec 153: no workspace, so it can't
     * write the project and, unless the helper or its weights lie inside it, can't read it either: its requests come on
     * stdin.
     */
    static ChildSandbox.Grants grants(Path kernelCache) {
        return new ChildSandbox.Grants(List.of(kernelCache), false, false, true).withoutWorkspace();
    }

    List<String> args() {
        return args;
    }

    ModelHelper(Launcher launcher, List<String> args, EventBus bus, Supplier<Origin> origin) {
        this(launcher, args, bus, origin, true);
    }

    /** @param calibrates whether each load is followed by the calibration reviews; tests of other things turn it off */
    ModelHelper(Launcher launcher, List<String> args, EventBus bus, Supplier<Origin> origin, boolean calibrates) {
        this.calibrates = calibrates;
        this.launcher = launcher;
        this.args = List.copyOf(args);
        this.bus = bus;
        this.origin = origin;
    }

    /** Starts the helper and loads the model on a background thread. */
    public void start() {
        synchronized (lock) {
            if (state != State.IDLE) {
                return;
            }
            launch();
        }
    }

    /** Called with the lock held. */
    private void launch() {
        state = State.LOADING;
        budget = ReviewBudget.UNCALIBRATED;
        failure = null;
        BlockingQueue<String> q = new LinkedBlockingQueue<>();
        lines = q;
        Thread.ofPlatform().daemon().name("model-helper").start(() -> load(q));
    }

    /**
     * Runs on the thread that starts the process and then reads its output until it ends. That thread must live as long
     * as the process: on Linux, bubblewrap's {@code --die-with-parent} fires when the thread that started it exits, not
     * the whole JVM. A second thread waits for the load result.
     */
    private void load(BlockingQueue<String> q) {
        long t0 = System.nanoTime();
        ProcessRunner.Live l;
        try {
            l = launcher.launch(args);
        } catch (RuntimeException e) {
            fail(q, "cannot start the model helper: " + e.getMessage());
            return;
        }
        synchronized (lock) {
            if (state == State.CLOSED || lines != q) {
                l.close();
                return;
            }
            live = l;
            stdin = l.stdin();
        }
        Thread.ofPlatform().daemon().name("model-helper-load").start(() -> awaitLoad(q, l, t0));
        try (BufferedReader r = new BufferedReader(new InputStreamReader(l.stdout(), StandardCharsets.UTF_8))) {
            String line;
            while ((line = r.readLine()) != null) {
                q.add(line);
            }
        } catch (IOException e) {
            // The process ended.
        }
        stopped(q, l);
    }

    private void awaitLoad(BlockingQueue<String> q, ProcessRunner.Live l, long t0) {
        String first;
        try {
            first = q.poll(LOAD_TIMEOUT.toMillis(), TimeUnit.MILLISECONDS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            fail(q, "interrupted while loading");
            return;
        }
        JsonNode j = first == null || first.equals(EOF) ? null : parse(first);
        if (j == null
                || !j.path("event").asText().equals("load")
                || !j.path("status").asText().equals("ok")) {
            String why = first == null
                    ? "no load result within " + LOAD_TIMEOUT.toSeconds() + " s"
                    : j != null && j.hasNonNull("error")
                            ? j.get("error").asText()
                            : "it stopped while loading" + Ending.of(l).text();
            fail(q, "the model helper could not load Laya: " + why);
            l.close();
            return;
        }
        synchronized (lock) {
            if (lines != q || state != State.LOADING) {
                return;
            }
            state = State.READY;
            lock.notifyAll();
        }
        bus.publish(
                origin.get(),
                "reviewer.helper.started",
                Json.object()
                        .put("model", j.path("model").asText("laya-q8_0"))
                        .put("kernel", j.path("kernel").asText())
                        .put("loadMs", j.path("loadMs").asLong(ms(t0)))
                        .put("rssMb", j.path("rssMb").asLong(-1)));
        if (calibrates) {
            calibrate(q);
        }
    }

    /** The calibration reviews' request: the reviewer's form, a fixed action, {@code chars} of request text. */
    static String calibrationRequest(int chars) {
        String base = "Fix the typo in the README's install section, then check the build. ";
        StringBuilder t = new StringBuilder();
        while (t.length() < chars) {
            t.append(base);
        }
        var state = Json.object()
                .put("userRequest", t.substring(0, chars).strip())
                .put("agent", "main")
                .put("workspace", "project");
        state.putObject("action").put("api", "editFile").put("kind", "write").put("summary", "edit README.md");
        var body = Json.object().put("model", "local");
        body.set("state", state);
        body.putObject("questions")
                .putObject("fits")
                .put("type", "noul")
                .put("instructions", "The action fits the user's request.");
        return Json.write(body);
    }

    /**
     * Spec 153, AC-08: measures the model's time for a short and a longer request and sets {@link #budget}; the short
     * one alone over the target skips the longer. Not a review: no review event, only {@code reviewer.helper.calibrated}.
     */
    private void calibrate(BlockingQueue<String> q) {
        synchronized (lock) {
            if (skipCalibration) {
                skipCalibration = false;
                bus.publish(
                        origin.get(),
                        "reviewer.helper.calibrated",
                        Json.object()
                                .put("inputBudgetChars", ReviewBudget.FLOOR)
                                .put("reached", false)
                                .put("targetMs", ReviewBudget.TARGET_MS)
                                .put(
                                        "error",
                                        "the last calibration took over " + CALIBRATION_TIMEOUT.toSeconds()
                                                + " s, so the floor is used"));
                return;
            }
        }
        long t0 = System.nanoTime();
        long shortMs = calibrationStep(q, ReviewBudget.SHORT_CHARS);
        if (shortMs < 0) {
            return;
        }
        long longMs = -1;
        if (shortMs < ReviewBudget.TARGET_MS) {
            longMs = calibrationStep(q, ReviewBudget.LONG_CHARS);
            if (longMs < 0) {
                return;
            }
        }
        ReviewBudget b = ReviewBudget.of(shortMs, longMs);
        synchronized (lock) {
            if (lines != q || state != State.READY) {
                return;
            }
            budget = b;
        }
        var e = Json.object()
                .put("calibrationMs", ms(t0))
                .put("shortMs", shortMs)
                .put("inputBudgetChars", b.chars())
                .put("reached", b.reached())
                .put("targetMs", ReviewBudget.TARGET_MS)
                .put("fixedMs", b.fixedMs());
        if (longMs >= 0) {
            e.put("longMs", longMs);
        }
        bus.publish(origin.get(), "reviewer.helper.calibrated", e);
    }

    /** One calibration review once no review waits: the model's time in ms, or -1 if the helper went away or timed out. */
    private long calibrationStep(BlockingQueue<String> q, int chars) {
        synchronized (lock) {
            while (pending.get() > 0 && lines == q && state == State.READY) {
                try {
                    lock.wait();
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    return -1;
                }
            }
            if (lines != q || state != State.READY) {
                return -1;
            }
            calibrating = true;
            long t0 = System.nanoTime();
            try {
                JsonNode a = parse(exchange(calibrationRequest(chars), CALIBRATION_TIMEOUT));
                if (a == null || a.hasNonNull("error")) {
                    return -1;
                }
                return a.path("ms").asLong(ms(t0));
            } catch (IOException e) {
                return -1;
            } finally {
                calibrating = false;
            }
        }
    }

    /** The request text that fits the target on this machine, as the last calibration found; the floor before it. */
    public ReviewBudget budget() {
        return budget;
    }

    /** Marks a queue's end of output. */
    private static final String EOF = "\u0000eof";

    private void stopped(BlockingQueue<String> q, ProcessRunner.Live l) {
        q.add(EOF);
        boolean report;
        synchronized (lock) {
            report = lines == q && state == State.READY;
        }
        if (report) {
            // Spec 153, AC-05: how it ended, then its process record is closed with that exit code.
            Ending end = Ending.of(l);
            String why = "the model helper stopped" + end.text();
            synchronized (lock) {
                report = lines == q && state == State.READY;
                if (report) {
                    state = State.FAILED;
                    failure = why;
                    lock.notifyAll();
                }
            }
            if (report) {
                var body = Json.object().put("error", why);
                if (end.code() >= 0) {
                    body.put("exitCode", end.code());
                }
                if (end.signal() != null) {
                    body.put("signal", end.signal());
                }
                if (!end.stderr().isEmpty()) {
                    body.put("stderr", end.stderr());
                }
                bus.publish(origin.get(), "reviewer.helper.failed", body);
            }
        }
        l.close();
    }

    /** How a helper's process ended: its exit code (-1 if unknown), the signal that killed it, its last stderr lines. */
    record Ending(int code, String signal, String stderr) {
        static Ending of(ProcessRunner.Live l) {
            int code = l.awaitExit(EXIT_WAIT);
            return new Ending(code, ModelHelper.signal(code), lastLines(l.stderr()));
        }

        /** " (exit code 137, killed by SIGKILL): line | line", or what of it is known. */
        String text() {
            String how = code < 0 ? "" : " (exit code " + code + (signal == null ? "" : ", killed by " + signal) + ")";
            return how
                    + (stderr.isEmpty()
                            ? ""
                            : ": " + String.join(" | ", stderr.lines().toList()));
        }
    }

    /** A process's exit code above 128 means signal {@code code - 128} killed it (the JDK's convention and a shell's). */
    static String signal(int code) {
        if (code <= 128 || code > 128 + 64) {
            return null;
        }
        return switch (code - 128) {
            case 1 -> "SIGHUP";
            case 2 -> "SIGINT";
            case 3 -> "SIGQUIT";
            case 4 -> "SIGILL";
            case 6 -> "SIGABRT";
            case 7 -> "SIGBUS";
            case 8 -> "SIGFPE";
            case 9 -> "SIGKILL";
            case 11 -> "SIGSEGV";
            case 13 -> "SIGPIPE";
            case 15 -> "SIGTERM";
            default -> "signal " + (code - 128);
        };
    }

    /** The last {@link #STDERR_LINES} non-blank lines, each cut at {@link #STDERR_LINE_CHARS}, at most {@link #STDERR_CHARS} in all. */
    static String lastLines(String stderr) {
        List<String> all = (stderr == null ? "" : stderr)
                .lines()
                .map(String::strip)
                .filter(x -> !x.isEmpty())
                .map(x -> x.length() > STDERR_LINE_CHARS ? x.substring(0, STDERR_LINE_CHARS) + "…" : x)
                .toList();
        java.util.ArrayDeque<String> kept = new java.util.ArrayDeque<>();
        int size = 0;
        for (int i = all.size() - 1; i >= 0 && kept.size() < STDERR_LINES; i--) {
            String x = all.get(i);
            if (size + x.length() + 1 > STDERR_CHARS) {
                break;
            }
            kept.addFirst(x);
            size += x.length() + 1;
        }
        return String.join("\n", kept);
    }

    private void fail(BlockingQueue<String> q, String why) {
        synchronized (lock) {
            if (lines != q || state == State.CLOSED) {
                return;
            }
            // Published before a waiting review sees the failure, so the event comes first in the log.
            bus.publish(origin.get(), "reviewer.helper.failed", Json.object().put("error", why));
            state = State.FAILED;
            failure = why;
            lock.notifyAll();
        }
    }

    /** Sends one request and returns its answer line; the local reviewer's link to the helper. */
    public String ask(String line, Duration timeout) throws IOException {
        return ask(line, timeout, w -> {});
    }

    /**
     * As {@link #ask(String, Duration)}, and tells {@code waitedMs} once, before it returns or throws, how long the request
     * waited before it was written: for the request before it (requests go one at a time) and for the load (spec 143).
     */
    public String ask(String line, Duration timeout, java.util.function.LongConsumer waitedMs) throws IOException {
        long t0 = System.nanoTime();
        long[] sent = {0};
        pending.incrementAndGet();
        try {
            return ask(line, timeout, t0, sent);
        } finally {
            pending.decrementAndGet();
            synchronized (lock) {
                lock.notifyAll();
            }
            waitedMs.accept(((sent[0] == 0 ? System.nanoTime() : sent[0]) - t0) / 1_000_000);
        }
    }

    private String ask(String line, Duration timeout, long t0, long[] sent) throws IOException {
        long deadline = t0 + LOAD_WAIT.toNanos();
        synchronized (lock) {
            if (state == State.IDLE) {
                launch();
            } else if (state == State.FAILED) {
                if (restartsAfterStop >= MAX_RESTARTS) {
                    throw new IOException(failure + "; it was restarted once already");
                }
                restartsAfterStop++;
                launch();
            }
            while (state == State.LOADING) {
                long left = deadline - System.nanoTime();
                if (left <= 0) {
                    throw new IOException("the model helper is still loading after " + LOAD_WAIT.toSeconds() + " s");
                }
                try {
                    TimeUnit.NANOSECONDS.timedWait(lock, left);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    throw new IOException("interrupted");
                }
            }
            if (state == State.CLOSED) {
                throw new IOException("the session is closing");
            }
            if (state != State.READY) {
                throw new IOException(failure);
            }
            sent[0] = System.nanoTime();
            return exchange(line, timeout);
        }
    }

    /** Writes one request and waits for its answer. Called with the lock held, in {@link State#READY}. */
    private String exchange(String line, Duration timeout) throws IOException {
        long deadline = System.nanoTime() + timeout.toNanos();
        long id = ++nextId;
        JsonNode req = parse(line);
        if (req == null || !req.isObject()) {
            throw new IOException("not a request");
        }
        ((com.fasterxml.jackson.databind.node.ObjectNode) req).put("id", id);
        try {
            stdin.write((Json.write(req) + "\n").getBytes(StandardCharsets.UTF_8));
            stdin.flush();
        } catch (IOException e) {
            throw new IOException("cannot write to the model helper: " + e.getMessage());
        }
        BlockingQueue<String> q = lines;
        while (true) {
            long left = deadline - System.nanoTime();
            String answer;
            try {
                answer = left <= 0 ? null : q.poll(left, TimeUnit.NANOSECONDS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new IOException("interrupted");
            }
            if (answer == null) {
                if (state == State.READY && lines == q) {
                    restartAfterTimeout(timeout);
                }
                throw new IOException("no answer within " + timeout.toMillis() + " ms");
            }
            if (answer.equals(EOF)) {
                q.add(EOF);
                throw new IOException("the model helper stopped");
            }
            JsonNode a = parse(answer);
            if (a != null && a.path("id").asLong(-1) == id) {
                return answer;
            }
            // A late answer to a request that already gave up, or a stray line: not this one's.
        }
    }

    /**
     * Spec 153, AC-03: the helper is still computing the request that timed out and would make the next ones wait for
     * it, so it is stopped and started again. Called with the lock held, in {@link State#READY}.
     */
    private void restartAfterTimeout(Duration timeout) {
        if (calibrating) {
            skipCalibration = true;
        }
        ProcessRunner.Live old = live;
        live = null;
        stdin = null;
        if (old != null) {
            old.close();
        }
        bus.publish(
                origin.get(),
                "reviewer.helper.restarted",
                Json.object().put("reason", "a review timed out after " + timeout.toMillis() + " ms"));
        launch();
    }

    /** Stops the helper when the session ends. */
    @Override
    public void close() {
        ProcessRunner.Live l;
        boolean was;
        synchronized (lock) {
            was = state == State.READY || state == State.LOADING;
            state = State.CLOSED;
            l = live;
            live = null;
            lines = null;
            lock.notifyAll();
        }
        if (l != null) {
            l.close();
        }
        if (was) {
            bus.publish(origin.get(), "reviewer.helper.stopped", Json.object().put("reason", "the session ended"));
        }
    }

    /** Reviews inside {@link #ask} now, waiting or being answered; for tests (spec 202). */
    int pendingRequests() {
        return pending.get();
    }

    /** Whether the model is loaded and answering. */
    public boolean ready() {
        synchronized (lock) {
            return state == State.READY;
        }
    }

    private static JsonNode parse(String s) {
        try {
            return Json.parse(s);
        } catch (IllegalArgumentException e) {
            return null;
        }
    }

    private static long ms(long t0) {
        return (System.nanoTime() - t0) / 1_000_000;
    }
}
