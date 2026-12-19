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
    static SpawnedProcess start(List<String> argv, Path cwd, Map<String, String> env, boolean pipeStdin, boolean mergeStderr, int[] inherited)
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
            // Every descriptor handed on must be numbered above the child's, so no dup2 overwrites one still to be copied.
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
            InputStream stdout = add(streams, new FileInputStream(proc(out[0])));
            int[] err = null;
            InputStream stderr = InputStream.nullInputStream();
            if (!mergeStderr) {
                err = Libc.pipe();
                mine.add(err[0]);
                mine.add(err[1]);
                stderr = add(streams, new FileInputStream(proc(err[0])));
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
            int pid = Libc.spawn(args[0], args, envp.toArray(new byte[0][]), bytes(cwd.toString()), in, out[1], err == null ? out[1] : err[1], from);
            streams.clear();
            return new SpawnedProcess(pid, stdin, stdout, stderr);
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
        private final InputStream stdout;
        private final InputStream stderr;
        private final ProcessHandle handle;
        private final CompletableFuture<Process> exit = new CompletableFuture<>();
        private boolean reaped;
        private int code;

        SpawnedProcess(int pid, OutputStream stdin, InputStream stdout, InputStream stderr) {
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
        }

        @Override
        public Process destroyForcibly() {
            signal(Libc.SIGKILL);
            return this;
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
            return "SpawnedProcess[pid=" + pid + ", exitValue=" + (isAlive() ? "\"not exited\"" : Integer.toString(exitValue())) + "]";
        }
    }
}
