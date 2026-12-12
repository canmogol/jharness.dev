package dev.jharness.process;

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

import com.fasterxml.jackson.databind.JsonNode;

import dev.jharness.events.EventBus;
import dev.jharness.events.Json;
import dev.jharness.events.Origin;

/**
 * The local reviewer's model process (spec 075, AC-04, AC-05): {@code jharness-model-helper serve}, started through
 * {@link ProcessRunner} in the child sandbox with no network, the kernel cache as its only writable folder.
 *
 * <p>{@link #start} loads it in the background, so the 2 s load overlaps the session's start. A review that comes while it
 * loads waits for the load (up to {@link #LOAD_WAIT}); its own timeout then bounds the answer. Requests go one at a time, each with an {@code id} the helper echoes, so an answer that
 * arrives after its review gave up is dropped instead of answering the next one. If the helper stops, the next review
 * starts it once more; after a second stop, reviews fail and follow {@code onError}.
 */
// The queue's identity says which start a reader or a launch belongs to, so `lines != q` compares references on purpose.
@SuppressWarnings("ReferenceEquality")
public final class ModelHelper implements AutoCloseable {

    /** How long the first line, the load result, may take. */
    static final Duration LOAD_TIMEOUT = Duration.ofMinutes(2);
    /** How long a review waits for the model to finish loading, before its own timeout starts. */
    static final Duration LOAD_WAIT = Duration.ofSeconds(30);
    /** Starts after the first; one restart. */
    static final int MAX_RESTARTS = 1;

    enum State { IDLE, LOADING, READY, FAILED, CLOSED }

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

    private State state = State.IDLE;
    private String failure;
    private int starts;
    private long nextId;
    private ProcessRunner.Live live;
    private OutputStream stdin;
    private BlockingQueue<String> lines;

    /**
     * @param weights Laya's file, as {@code jharness models pull laya} wrote it
     * @param kernelCache the folder the helper unpacks its Rust kernel into, and the only one it may write to
     */
    public static ModelHelper of(ProcessRunner runner, Executable exe, Path weights, Path kernelCache, Path cwd, EventBus bus,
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
        return new ModelHelper(l, List.of("serve", "--weights", weights.toString(), "--kernel-cache", kernelCache.toString()), bus, origin);
    }

    /**
     * No network; the kernel cache is the only folder it may write to besides the session's own (AC-04). On macOS it may
     * open POSIX semaphores, which a native image's signal dispatcher needs.
     */
    static ChildSandbox.Grants grants(Path kernelCache) {
        return new ChildSandbox.Grants(List.of(kernelCache), false, false, true);
    }

    List<String> args() {
        return args;
    }

    ModelHelper(Launcher launcher, List<String> args, EventBus bus, Supplier<Origin> origin) {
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
        starts++;
        state = State.LOADING;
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
        if (j == null || !j.path("event").asText().equals("load") || !j.path("status").asText().equals("ok")) {
            String why = first == null ? "no load result within " + LOAD_TIMEOUT.toSeconds() + " s"
                    : j != null && j.hasNonNull("error") ? j.get("error").asText()
                    : "it stopped while loading" + tail(l.stderr());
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
        bus.publish(origin.get(), "reviewer.helper.started", Json.object().put("model", j.path("model").asText("laya-q8_0"))
                .put("kernel", j.path("kernel").asText()).put("loadMs", j.path("loadMs").asLong(ms(t0))).put("rssMb", j.path("rssMb").asLong(-1)));
    }

    /** Marks a queue's end of output. */
    private static final String EOF = "\u0000eof";

    private void stopped(BlockingQueue<String> q, ProcessRunner.Live l) {
        q.add(EOF);
        boolean report;
        synchronized (lock) {
            report = lines == q && state == State.READY;
            if (report) {
                state = State.FAILED;
                failure = "the model helper stopped";
                lock.notifyAll();
            }
        }
        if (report) {
            bus.publish(origin.get(), "reviewer.helper.failed", Json.object().put("error", "the model helper stopped" + tail(l.stderr())));
        }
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
        return ask(line, timeout, w -> { });
    }

    /**
     * As {@link #ask(String, Duration)}, and tells {@code waitedMs} once, before it returns or throws, how long the request
     * waited before it was written: for the request before it (requests go one at a time) and for the load (spec 143).
     */
    public String ask(String line, Duration timeout, java.util.function.LongConsumer waitedMs) throws IOException {
        long t0 = System.nanoTime();
        long[] sent = {0};
        try {
            return ask(line, timeout, t0, sent);
        } finally {
            waitedMs.accept(((sent[0] == 0 ? System.nanoTime() : sent[0]) - t0) / 1_000_000);
        }
    }

    private String ask(String line, Duration timeout, long t0, long[] sent) throws IOException {
        long deadline = t0 + LOAD_WAIT.toNanos();
        synchronized (lock) {
            if (state == State.IDLE) {
                launch();
            } else if (state == State.FAILED) {
                if (starts > MAX_RESTARTS) {
                    throw new IOException(failure + "; it was restarted once already");
                }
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
            deadline = sent[0] + timeout.toNanos();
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

    private static String tail(String stderr) {
        String s = stderr == null ? "" : stderr.strip();
        if (s.isEmpty()) {
            return "";
        }
        String last = s.lines().reduce((a, b) -> b).orElse("");
        return ": " + (last.length() > 300 ? last.substring(0, 300) : last);
    }

    private static long ms(long t0) {
        return (System.nanoTime() - t0) / 1_000_000;
    }
}
