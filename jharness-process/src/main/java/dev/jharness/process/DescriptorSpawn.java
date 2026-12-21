package dev.jharness.process;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.util.stream.Stream;

/**
 * Spec 201: {@link ProcessRunner}'s start path for a bubblewrap run that binds paths by descriptor (Linux). The JDK closes
 * every descriptor above 2 in a child, so this one starts it with {@code posix_spawn}: stdin from {@code /dev/null} or a
 * pipe, stdout and stderr as pipes (or stderr into stdout), the given descriptors as 3, 4, ..., and every other
 * descriptor closed. Only {@code ProcessRunner} calls it, with the argv the sandbox built.
 */
final class DescriptorSpawn {

    private DescriptorSpawn() {}

    /** Tests only: runs with the child's pid right after it started, before it is tracked (review F7). */
    static volatile java.util.function.IntConsumer afterSpawn = pid -> {};

    /** Why runs with descriptors can't start here, or empty. */
    static java.util.Optional<String> unsupported() {
        return Libc.unsupported();
    }

    /**
     * Starts {@code argv} (its first entry an absolute path) in {@code cwd} with exactly {@code env}.
     *
     * @param pipeStdin a pipe for stdin ({@link Process#getOutputStream()}), else {@code /dev/null}
     * @param mergeStderr stderr into stdout, as {@link ProcessBuilder#redirectErrorStream(boolean)}
     * @param inherited descriptors the child gets as 3, 4, ...; the caller still owns and closes them
     */
    static SpawnedProcess start(
            List<String> argv,
            Path cwd,
            Map<String, String> env,
            boolean pipeStdin,
            boolean mergeStderr,
            int[] inherited)
            throws IOException {
        if (argv.isEmpty() || !argv.getFirst().startsWith("/")) {
            throw new IOException("the program must be an absolute path");
        }
        byte[][] args = new byte[argv.size()][];
        for (int i = 0; i < argv.size(); i++) {
            args[i] = bytes(argv.get(i));
        }
        List<byte[]> envp = new ArrayList<>();
        for (Map.Entry<String, String> e : env.entrySet()) {
            if (e.getKey().isEmpty() || e.getKey().indexOf('=') >= 0) {
                throw new IOException("bad environment variable name: " + e.getKey());
            }
            envp.add(bytes(e.getKey() + "=" + e.getValue()));
        }
        List<Integer> mine = new ArrayList<>();
        List<AutoCloseable> streams = new ArrayList<>();
        try {
            // Every descriptor handed on must be numbered above the child's, so no dup2 overwrites one still to be
            // copied.
            int[] from = inherited.clone();
            for (int i = 0; i < from.length; i++) {
                if (from[i] < 3 + from.length) {
                    from[i] = Libc.dupAbove(from[i], 3 + from.length);
                    mine.add(from[i]);
                }
            }
            int[] out = Libc.pipe();
            mine.add(out[0]);
            mine.add(out[1]);
            // Opened through /proc while JHarness still holds both ends, so no open waits for the other end.
            PipeInputStream stdout = add(streams, new PipeInputStream(new FileInputStream(proc(out[0]))));
            int[] err = null;
            PipeInputStream stderr = new PipeInputStream(InputStream.nullInputStream());
            if (!mergeStderr) {
                err = Libc.pipe();
                mine.add(err[0]);
                mine.add(err[1]);
                stderr = add(streams, new PipeInputStream(new FileInputStream(proc(err[0]))));
            }
            Libc.Stdin in = new Libc.NullStdin();
            OutputStream stdin = OutputStream.nullOutputStream();
            if (pipeStdin) {
                int[] p = Libc.pipe();
                mine.add(p[0]);
                mine.add(p[1]);
                stdin = add(streams, new FileOutputStream(proc(p[1])));
                in = new Libc.PipeStdin(p[0]);
            }
            int pid = Libc.spawn(
                    args[0],
                    args,
                    envp.toArray(new byte[0][]),
                    bytes(cwd.toString()),
                    in,
                    out[1],
                    err == null ? out[1] : err[1],
                    from);
            try {
                afterSpawn.accept(pid);
                SpawnedProcess p = new SpawnedProcess(pid, stdin, stdout, stderr);
                streams.clear();
                return p;
            } catch (RuntimeException | Error e) {
                // Review F7: nothing would wait for it or stop it; the streams close below.
                try {
                    Libc.kill(pid, Libc.SIGKILL);
                    Libc.reap(pid);
                } catch (IOException ignored) {
                    // Gone already, or not ours to reap.
                }
                throw e;
            }
        } finally {
            mine.forEach(Libc::close);
            for (AutoCloseable c : streams) {
                try {
                    c.close();
                } catch (Exception e) {
                    // Nothing started; the descriptor is gone either way.
                }
            }
        }
    }

    private static <T extends AutoCloseable> T add(List<AutoCloseable> streams, T c) {
        streams.add(c);
        return c;
    }

    /**
     * Review F5: a pipe from the child, as the JDK's: once the child ended, what it wrote and nobody read yet is kept and the
     * pipe closed, so a grandchild that still holds it doesn't hold a reader; {@link #close} makes reads fail.
     */
    static final class PipeInputStream extends InputStream {
        private final java.util.concurrent.locks.ReentrantLock lock = new java.util.concurrent.locks.ReentrantLock();
        private volatile InputStream in;
        private volatile boolean closed;

        PipeInputStream(InputStream in) {
            this.in = in;
        }

        private InputStream open() throws IOException {
            if (closed) {
                throw new IOException("Stream closed");
            }
            return in;
        }

        @Override
        public int read() throws IOException {
            lock.lock();
            try {
                return open().read();
            } finally {
                lock.unlock();
            }
        }

        @Override
        public int read(byte[] b, int off, int len) throws IOException {
            lock.lock();
            try {
                return open().read(b, off, len);
            } finally {
                lock.unlock();
            }
        }

        @Override
        public int available() throws IOException {
            return open().available();
        }

        /** The child ended: keep what is waiting in the pipe, then close it; skipped while a reader is reading it. */
        void processExited() {
            if (closed || !lock.tryLock()) {
                return;
            }
            try {
                InputStream live = in;
                java.io.ByteArrayOutputStream kept = new java.io.ByteArrayOutputStream();
                try {
                    int n;
                    while ((n = live.available()) > 0) {
                        byte[] b = live.readNBytes(n);
                        if (b.length == 0) {
                            break;
                        }
                        kept.write(b);
                    }
                    live.close();
                } catch (IOException e) {
                    return;
                }
                in = new java.io.ByteArrayInputStream(kept.toByteArray());
            } finally {
                lock.unlock();
            }
        }

        @Override
        public void close() throws IOException {
            closed = true;
            in.close();
        }
    }

    private static File proc(int fd) {
        return new File("/proc/self/fd/" + fd);
    }

    private static byte[] bytes(String s) throws IOException {
        if (s.indexOf('\0') >= 0) {
            throw new IOException("an argument or variable holds a NUL");
        }
        return s.getBytes(Libc.NATIVE_CHARSET);
    }

    /**
     * A child started by {@link DescriptorSpawn}. A named thread waits for it to end without reaping it; it is then reaped
     * under the lock {@link #destroy} takes, so a signal never reaches another process that got its pid.
     */
    static final class SpawnedProcess extends Process {
        private final int pid;
        private final OutputStream stdin;
        private final PipeInputStream stdout;
        private final PipeInputStream stderr;
        private final ProcessHandle handle;
        private final CompletableFuture<Process> exit = new CompletableFuture<>();
        private boolean reaped;
        private int code;

        SpawnedProcess(int pid, OutputStream stdin, PipeInputStream stdout, PipeInputStream stderr) {
            this.pid = pid;
            this.stdin = stdin;
            this.stdout = stdout;
            this.stderr = stderr;
            this.handle = ProcessHandle.of(pid).orElse(null);
            Thread.ofPlatform().daemon().name("jharness-spawn-wait-" + pid).start(this::await);
        }

        private void await() {
            int status;
            try {
                Libc.awaitEnd(pid);
                // Before it counts as ended, so a read after waitFor gets what it wrote and then the end.
                stdout.processExited();
                stderr.processExited();
                synchronized (this) {
                    status = Libc.reap(pid);
                    reaped = true;
                    code = exitCode(status);
                    notifyAll();
                }
            } catch (IOException e) {
                synchronized (this) {
                    reaped = true;
                    code = -1;
                    notifyAll();
                }
            }
            exit.complete(this);
        }

        /** The JDK's exit value: the exit status, or 128 + N when signal N ended it. */
        static int exitCode(int status) {
            int sig = status & 0x7f;
            return sig == 0 ? (status >> 8) & 0xff : 0x80 + sig;
        }

        @Override
        public OutputStream getOutputStream() {
            return stdin;
        }

        @Override
        public InputStream getInputStream() {
            return stdout;
        }

        @Override
        public InputStream getErrorStream() {
            return stderr;
        }

        @Override
        public synchronized int waitFor() throws InterruptedException {
            while (!reaped) {
                wait();
            }
            return code;
        }

        @Override
        public synchronized boolean waitFor(long timeout, TimeUnit unit) throws InterruptedException {
            long end = System.nanoTime() + unit.toNanos(timeout);
            while (!reaped) {
                long left = end - System.nanoTime();
                if (left <= 0) {
                    return false;
                }
                TimeUnit.NANOSECONDS.timedWait(this, left);
            }
            return true;
        }

        @Override
        public synchronized int exitValue() {
            if (!reaped) {
                throw new IllegalThreadStateException("process hasn't exited");
            }
            return code;
        }

        @Override
        public synchronized boolean isAlive() {
            return !reaped;
        }

        private synchronized void signal(int sig) {
            if (!reaped) {
                try {
                    Libc.kill(pid, sig);
                } catch (IOException e) {
                    // It ended meanwhile, or can't be signalled; waitFor tells.
                }
            }
        }

        @Override
        public void destroy() {
            signal(Libc.SIGTERM);
            closeStreams();
        }

        @Override
        public Process destroyForcibly() {
            signal(Libc.SIGKILL);
            closeStreams();
            return this;
        }

        /** Review F5: as the JDK's destroy does. */
        private void closeStreams() {
            for (java.io.Closeable c : new java.io.Closeable[] {stdin, stdout, stderr}) {
                try {
                    c.close();
                } catch (IOException e) {
                    // Closed either way.
                }
            }
        }

        @Override
        public boolean supportsNormalTermination() {
            return true;
        }

        @Override
        public long pid() {
            return pid;
        }

        @Override
        public CompletableFuture<Process> onExit() {
            return exit.thenApply(p -> p);
        }

        @Override
        public ProcessHandle toHandle() {
            if (handle == null) {
                throw new UnsupportedOperationException("process " + pid + " ended before its handle was taken");
            }
            return handle;
        }

        @Override
        public Stream<ProcessHandle> children() {
            return handle == null ? Stream.empty() : handle.children();
        }

        @Override
        public Stream<ProcessHandle> descendants() {
            return handle == null ? Stream.empty() : handle.descendants();
        }

        @Override
        public String toString() {
            return "SpawnedProcess[pid=" + pid + ", exitValue="
                    + (isAlive() ? "\"not exited\"" : Integer.toString(exitValue())) + "]";
        }
    }
}
