package dev.jharness.lsp;

import java.io.Closeable;
import java.io.IOException;
import java.nio.channels.SeekableByteChannel;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.SecureDirectoryStream;
import java.nio.file.StandardOpenOption;
import java.nio.file.attribute.PosixFileAttributeView;
import java.nio.file.attribute.PosixFilePermission;
import java.time.Duration;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;

/**
 * Spec 180 re-review A1: opens a name in a folder held as a {@link SecureDirectoryStream}, never following a link, without
 * the caller ever blocking. Java has no {@code O_NONBLOCK}, so opening a FIFO swapped in for a file or a folder waits
 * until it gets a writer, and so does a permission change on one where the system has no no-follow {@code fchmodat}.
 * Such a call holds its folder stream's lock while it waits, so closing that stream would wait as well.
 *
 * <p>So each call runs on its own daemon thread against its own copy of the folder: the folder's {@code .} opened through
 * the stream, which is always that folder, never a link or a FIFO. That thread closes its copy once the call returns. The
 * caller waits at most {@link #WAIT} and then gives up ({@link Stuck}); the streams it holds were never used by the
 * blocked call, so closing them can't wait. A result that arrives later is closed at once. A blocked thread stays parked
 * until the FIFO gets a writer or the process exits.
 *
 * <p>Re-review B1: such parked threads are capped. At most {@link #MAX_STUCK} calls are in flight at once, a parked one
 * included; past that, a call is refused at once ({@link Full}), with no thread and no copy of the folder. A slot comes
 * back when its call returns. And in one {@link #inOnePass pass} (one {@code /undo} or {@code /diff}, one edit's
 * planning), once a call got stuck, later ones wait only {@link #AFTER_STUCK}, so N swapped files can't cost N times
 * {@link #WAIT}.
 */
public final class BoundedOpen {

    private BoundedOpen() {}

    /** How long a call may take before it is refused (only something like a FIFO swapped in waits that long). */
    public static final Duration WAIT = Duration.ofSeconds(5);

    /** Re-review B1: how many calls may be in flight at once, stuck ones included (a host bound, not a setting). */
    public static final int MAX_STUCK = 16;

    /** How long a call waits, within a pass, once another call in it got stuck. */
    public static final Duration AFTER_STUCK = Duration.ofSeconds(1);

    /** The call didn't finish within {@link #WAIT}: what has the name blocks when opened, as a FIFO does. */
    public static sealed class Stuck extends IOException permits Full {
        private static final long serialVersionUID = 1L;

        Stuck(Path name) {
            super(name + " isn't a plain file or folder (opening it didn't finish)");
        }

        Stuck(String message) {
            super(message);
        }
    }

    /** Re-review B1: refused without trying, since {@link #MAX_STUCK} calls are already in flight. */
    public static final class Full extends Stuck {
        private static final long serialVersionUID = 1L;

        Full(Path name) {
            super(name + " wasn't opened: too many opens (" + MAX_STUCK
                    + ") are already stuck on files that block, such as FIFOs swapped in; refused without waiting");
        }
    }

    /** Calls in flight; a parked call keeps its slot until it returns. */
    private static final java.util.concurrent.Semaphore SLOTS = new java.util.concurrent.Semaphore(MAX_STUCK);

    /** The current thread's pass: whether a call in it got stuck; null outside a pass. */
    private static final ThreadLocal<boolean[]> PASS = new ThreadLocal<>();

    /** Work run as one pass. */
    public interface Pass<T, X extends Exception> {
        T run() throws X;
    }

    /**
     * Runs {@code p} as one pass: after the first call in it that gets stuck, later calls on this thread wait only
     * {@link #AFTER_STUCK}. A pass inside a pass is part of the outer one.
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

    /** For tests: calls in flight now. */
    static int inFlight() {
        return MAX_STUCK - SLOTS.availablePermits();
    }

    /** One call on the folder's copy; may block. */
    public interface Call<T extends Closeable> {
        T run(SecureDirectoryStream<Path> folder) throws IOException;
    }

    private static final ExecutorService THREADS = Executors.newCachedThreadPool(
            r -> Thread.ofPlatform().daemon().name("bounded-open").unstarted(r));

    private static final Path SELF = Path.of(".");

    /** The folder {@code name} in {@code dir}, opened without following a link. */
    public static SecureDirectoryStream<Path> folder(SecureDirectoryStream<Path> dir, Path name) throws IOException {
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
     * @throws Stuck when it didn't finish in time (or the caller was interrupted)
     */
    public static <T extends Closeable> T run(SecureDirectoryStream<Path> dir, Path name, Call<T> call) throws IOException {
        if (!SLOTS.tryAcquire()) {
            throw new Full(name);
        }
        SecureDirectoryStream<Path> copy;
        try {
            copy = dir.newDirectoryStream(SELF, LinkOption.NOFOLLOW_LINKS);
        } catch (IOException | RuntimeException | Error e) {
            SLOTS.release();
            throw e;
        }
        var done = new CompletableFuture<T>();
        boolean[] abandoned = {false};
        try {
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
        boolean[] pass = PASS.get();
        Duration wait = pass != null && pass[0] ? AFTER_STUCK : WAIT;
        try {
            return done.get(wait.toMillis(), TimeUnit.MILLISECONDS);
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
