package dev.jharness.lsp;

import java.io.Closeable;
import java.io.IOException;
import java.nio.channels.SeekableByteChannel;
import java.nio.file.LinkOption;
import java.nio.file.NotDirectoryException;
import java.nio.file.Path;
import java.nio.file.SecureDirectoryStream;
import java.nio.file.StandardOpenOption;
import java.nio.file.attribute.BasicFileAttributeView;
import java.nio.file.attribute.BasicFileAttributes;
import java.nio.file.attribute.PosixFileAttributeView;
import java.nio.file.attribute.PosixFilePermission;
import java.time.Duration;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.function.Consumer;

/**
 * Spec 180 re-review A1: opens a name in a folder held as a {@link SecureDirectoryStream}, never following a link, without
 * the caller ever blocking. Java has no {@code O_NONBLOCK}, so opening a FIFO swapped in for a file or a folder waits
 * until it gets a writer, and so does a permission change on one where the system has no no-follow {@code fchmodat}.
 * Such a call holds its folder stream's lock while it waits, so closing that stream would wait as well.
 *
 * <p>So each call runs on its own daemon thread against its own copy of the folder: the folder's {@code .} opened through
 * the stream, which is always that folder, never a link or a FIFO. That thread closes its copy once the call returns. The
 * caller waits at most {@link #WAIT} and then gives up ({@link Stuck}); the streams it holds were never used by the
 * blocked call, so closing them can't wait. A result that arrives later is closed at once.
 *
 * <p>Re-reviews B1 and C1 keep blocked calls few and short:
 * <ul>
 * <li>A folder's type is checked through the stream before it is opened, so something left in place of a folder (a FIFO,
 * a link) is refused without an open.
 * <li>A call that times out is woken: what has the name is opened for reading and writing through the caller's stream,
 * which never blocks on a FIFO and counts as its writer, so the parked open returns and gives its slot back.
 * <li>At most {@link #MAX_STUCK} calls are in flight at once; past that a call is refused at once ({@link Full}), with no
 * thread and no copy of the folder.
 * <li>In one {@link #inOnePass pass} (one {@code /undo} or {@code /diff}, one edit's planning), once a call got stuck,
 * every later one is refused at once ({@link Skipped}), so a pass blocks one thread for at most {@link #WAIT}.
 * </ul>
 */
public final class BoundedOpen {

    private BoundedOpen() {}

    /** How long a call may take before it is refused (only something like a FIFO swapped in waits that long). */
    public static final Duration WAIT = Duration.ofSeconds(5);

    /**
     * Re-reviews B1, C1: how many calls may be in flight at once, stuck ones included. A host bound in code, not a
     * setting: only a FIFO swapped in during a call (a race won) takes a slot past its wait, and only until it is woken.
     * 32 keeps the descriptors parked calls can hold (two each) far below macOS's default limit of 256.
     */
    public static final int MAX_STUCK = 32;

    /** How long a timed-out call's waking handle stays open at most, for the parked open to see its writer. */
    private static final Duration WAKE = Duration.ofSeconds(1);

    /** The call didn't finish within {@link #WAIT}: what has the name blocks when opened, as a FIFO does. */
    public static sealed class Stuck extends IOException permits NotTried {
        private static final long serialVersionUID = 1L;

        /** Why, without naming the file, so a caller can name the one it meant (re-review D1). */
        private final String reason;

        Stuck(Path name) {
            this(name, "opening it didn't finish in " + WAIT.toSeconds() + " s (something that blocks, such as a FIFO, was swapped in)");
        }

        Stuck(Path name, String reason) {
            super(name + ": " + reason);
            this.reason = reason;
        }

        /** Why it wasn't opened, without the name. */
        public String reason() {
            return reason;
        }
    }

    /** Refused at once, without trying; the message says why. */
    public abstract static sealed class NotTried extends Stuck permits Full, Skipped {
        private static final long serialVersionUID = 1L;

        NotTried(Path name, String reason) {
            super(name, reason);
        }
    }

    /** Re-review B1: refused without trying, since {@link #MAX_STUCK} calls are already in flight. */
    public static final class Full extends NotTried {
        private static final long serialVersionUID = 1L;

        Full(Path name) {
            super(name, "not opened: too many opens (" + MAX_STUCK
                    + ") are already stuck on files that block, such as FIFOs swapped in; refused without waiting");
        }
    }

    /** Re-review C1: refused without trying, since an earlier open in the same pass got stuck. */
    public static final class Skipped extends NotTried {
        private static final long serialVersionUID = 1L;

        Skipped(Path name) {
            super(name, "not opened: an earlier open in the same step got stuck on a file that blocks, such as a FIFO swapped in");
        }
    }

    /** One call on the folder's copy; may block. */
    public interface Call<T extends Closeable> {
        T run(SecureDirectoryStream<Path> folder) throws IOException;
    }

    /** Work run as one pass. */
    public interface Pass<T, X extends Exception> {
        T run() throws X;
    }

    private static final ExecutorService THREADS = Executors.newCachedThreadPool(
            r -> Thread.ofPlatform().daemon().name("bounded-open").unstarted(r));

    private static final Path SELF = Path.of(".");

    /** Calls in flight; a parked call keeps its slot until it returns. */
    private static final Semaphore SLOTS = new Semaphore(MAX_STUCK);

    /** The current thread's pass: whether a call in it got stuck; null outside a pass. */
    private static final ThreadLocal<boolean[]> PASS = new ThreadLocal<>();

    private static volatile String failAt;

    /** For tests: {@code copy} or {@code execute} makes that step of starting a call fail; null for none. */
    static void failAt(String stage) {
        failAt = stage;
    }

    private static volatile Consumer<Boolean> watch;

    /** For tests: told, at each call on the calling thread, whether it runs in a pass; null to stop. */
    public static void watchCalls(Consumer<Boolean> w) {
        watch = w;
    }

    /** For tests: calls in flight now. */
    static int inFlight() {
        return MAX_STUCK - SLOTS.availablePermits();
    }

    /**
     * Runs {@code p} as one pass: after the first call in it that gets stuck, later calls on this thread are refused at
     * once. A pass inside a pass is part of the outer one.
     */
    public static <T, X extends Exception> T inOnePass(Pass<T, X> p) throws X {
        if (PASS.get() != null) {
            return p.run();
        }
        PASS.set(new boolean[1]);
        try {
            return p.run();
        } finally {
            PASS.remove();
        }
    }

    /**
     * The folder {@code name} in {@code dir}, opened without following a link. Its type is checked first (C1), so
     * anything else at the name is refused without an open.
     *
     * @throws NotDirectoryException when the name isn't a folder (a link, a file, a FIFO)
     */
    public static SecureDirectoryStream<Path> folder(SecureDirectoryStream<Path> dir, Path name) throws IOException {
        // A pass with a stuck open refuses the rest first, before the type is read (re-review G: "not tried", not "not a folder").
        boolean[] pass = PASS.get();
        if (pass != null && pass[0]) {
            throw new Skipped(name);
        }
        BasicFileAttributes a = dir.getFileAttributeView(name, BasicFileAttributeView.class, LinkOption.NOFOLLOW_LINKS).readAttributes();
        if (!a.isDirectory()) {
            throw new NotDirectoryException(name + " (" + (a.isSymbolicLink() ? "a link" : "not a folder") + ")");
        }
        return run(dir, name, d -> d.newDirectoryStream(name, LinkOption.NOFOLLOW_LINKS));
    }

    /** The file {@code name} in {@code dir}, opened for reading without following a link. */
    public static SeekableByteChannel forReading(SecureDirectoryStream<Path> dir, Path name) throws IOException {
        return run(dir, name, d -> d.newByteChannel(name, Set.of(StandardOpenOption.READ, LinkOption.NOFOLLOW_LINKS)));
    }

    /** Sets the permission bits of {@code name} in {@code dir}, not following a link. */
    public static void setPermissions(SecureDirectoryStream<Path> dir, Path name, Set<PosixFilePermission> perms) throws IOException {
        run(dir, name, d -> {
            d.getFileAttributeView(name, PosixFileAttributeView.class, LinkOption.NOFOLLOW_LINKS).setPermissions(perms);
            return null;
        });
    }

    /**
     * Runs {@code call} on a copy of {@code dir}, on its own thread, waiting at most {@link #WAIT}.
     *
     * @throws Stuck when it didn't finish in time (or the caller was interrupted), or wasn't tried ({@link NotTried})
     */
    public static <T extends Closeable> T run(SecureDirectoryStream<Path> dir, Path name, Call<T> call) throws IOException {
        boolean[] pass = PASS.get();
        Consumer<Boolean> w = watch;
        if (w != null) {
            w.accept(pass != null);
        }
        if (pass != null && pass[0]) {
            throw new Skipped(name);
        }
        if (!SLOTS.tryAcquire()) {
            throw new Full(name);
        }
        SecureDirectoryStream<Path> copy;
        try {
            if ("copy".equals(failAt)) {
                throw new IOException("test: copy");
            }
            copy = dir.newDirectoryStream(SELF, LinkOption.NOFOLLOW_LINKS);
        } catch (IOException | RuntimeException | Error e) {
            SLOTS.release();
            throw e;
        }
        var done = new CompletableFuture<T>();
        var finished = new CountDownLatch(1);
        boolean[] abandoned = {false};
        try {
            if ("execute".equals(failAt)) {
                throw new java.util.concurrent.RejectedExecutionException("test: execute");
            }
            THREADS.execute(() -> {
                T r;
                try {
                    r = call.run(copy);
                } catch (IOException | RuntimeException e) {
                    done.completeExceptionally(e);
                    return;
                } finally {
                    closeQuietly(copy);
                    SLOTS.release();
                    finished.countDown();
                }
                // Handed over only while the caller still waits; otherwise closed here, so a late result never leaks.
                synchronized (abandoned) {
                    if (!abandoned[0]) {
                        done.complete(r);
                        return;
                    }
                }
                closeQuietly(r);
            });
        } catch (RuntimeException | Error e) {
            // Not started (no thread to be had, say): nothing else will close the copy or give the slot back.
            closeQuietly(copy);
            SLOTS.release();
            throw e;
        }
        try {
            return done.get(WAIT.toMillis(), TimeUnit.MILLISECONDS);
        } catch (TimeoutException | InterruptedException e) {
            if (e instanceof InterruptedException) {
                Thread.currentThread().interrupt();
            }
            if (pass != null) {
                pass[0] = true;
            }
            synchronized (abandoned) {
                abandoned[0] = true;
            }
            wake(dir, name, finished);
            if (done.isDone() && !done.isCompletedExceptionally()) {
                closeQuietly(done.join());
            }
            throw new Stuck(name);
        } catch (ExecutionException e) {
            if (e.getCause() instanceof IOException io) {
                throw io;
            }
            if (e.getCause() instanceof RuntimeException re) {
                throw re;
            }
            throw new IOException(e.getCause());
        }
    }

    /**
     * Re-review C1: wakes a call parked on what has {@code name}: when that is a FIFO, opens it for reading and writing
     * through the caller's stream (no create, no truncate, no link followed; this never blocks on a FIFO and makes it a
     * writer), and keeps it open until the parked call returns, at most {@link #WAKE}.
     */
    private static void wake(SecureDirectoryStream<Path> dir, Path name, CountDownLatch finished) {
        try {
            BasicFileAttributes a = dir.getFileAttributeView(name, BasicFileAttributeView.class, LinkOption.NOFOLLOW_LINKS).readAttributes();
            if (!a.isOther()) {
                return;
            }
            SeekableByteChannel writer = dir.newByteChannel(name, Set.of(StandardOpenOption.READ, StandardOpenOption.WRITE, LinkOption.NOFOLLOW_LINKS));
            try {
                finished.await(WAKE.toMillis(), TimeUnit.MILLISECONDS);
            } finally {
                writer.close();
            }
        } catch (IOException | RuntimeException e) {
            // Gone or not a FIFO any more: the call stays parked and keeps its slot until something wakes it.
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    private static void closeQuietly(Closeable c) {
        if (c == null) {
            return;
        }
        try {
            c.close();
        } catch (IOException ignored) {
            // Nobody reads it; closing is all that is left.
        }
    }
}
