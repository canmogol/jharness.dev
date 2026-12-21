package dev.jharness.process;

import static java.lang.foreign.ValueLayout.ADDRESS;
import static java.lang.foreign.ValueLayout.JAVA_BYTE;
import static java.lang.foreign.ValueLayout.JAVA_INT;
import static java.lang.foreign.ValueLayout.JAVA_SHORT;

import java.io.IOException;
import java.lang.foreign.Arena;
import java.lang.foreign.FunctionDescriptor;
import java.lang.foreign.Linker;
import java.lang.foreign.MemoryLayout;
import java.lang.foreign.MemorySegment;
import java.lang.foreign.StructLayout;
import java.lang.invoke.MethodHandle;
import java.lang.invoke.VarHandle;
import java.nio.charset.Charset;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.Optional;

/**
 * Spec 201: the libc calls that bind a {@code reads} path by descriptor on Linux ({@code openat}, {@code fstat},
 * {@code fcntl}, {@code close}) and start bubblewrap with those descriptors ({@code pipe2}, {@code posix_spawn} and its
 * file actions and attributes, {@code waitid}, {@code waitpid}, {@code kill}), through the Foreign Function and Memory
 * API, as spec 203 does for non-blocking opens. Linux on x86-64 and AArch64 only; anywhere else {@link #PLATFORM} is
 * null and nothing here is called.
 *
 * <p>The downcall descriptors are registered for Native Image in this module's {@code reachability-metadata.json}.
 */
final class Libc {

    private Libc() {}

    /**
     * One platform's constants.
     *
     * @param modeOffset where {@code st_mode} (32 bits) sits in {@code struct stat}
     */
    record Platform(String name, int oDirectory, int oNofollow, long modeOffset) {}

    /** Linux on x86-64: {@code asm/fcntl.h}, {@code struct stat} from {@code asm/stat.h}. */
    static final Platform LINUX_AMD64 = new Platform("linux-amd64", 0200000, 0400000, 24);

    /** Linux on AArch64: {@code arch/arm64} flags, the generic {@code struct stat}. */
    static final Platform LINUX_AARCH64 = new Platform("linux-aarch64", 040000, 0100000, 16);

    static final Platform PLATFORM = platform(System.getProperty("os.name", ""), System.getProperty("os.arch", ""));

    static Platform platform(String os, String arch) {
        if (!os.startsWith("Linux")) {
            return null;
        }
        String a = arch.toLowerCase(Locale.ROOT);
        if (a.equals("amd64") || a.equals("x86_64")) {
            return LINUX_AMD64;
        }
        return a.equals("aarch64") || a.equals("arm64") ? LINUX_AARCH64 : null;
    }

    static final int AT_FDCWD = -100;
    static final int O_RDONLY = 0;
    static final int O_PATH = 010000000;
    static final int O_CLOEXEC = 02000000;
    static final int F_DUPFD_CLOEXEC = 1030;

    static final int EINTR = 4;
    static final int ENOENT = 2;
    static final int ESRCH = 3;
    static final int ENOTDIR = 20;
    static final int ELOOP = 40;
    static final int ECHILD = 10;

    static final int S_IFMT = 0170000;
    static final int S_IFDIR = 0040000;
    static final int S_IFREG = 0100000;

    static final int SIGKILL = 9;
    static final int SIGTERM = 15;

    static final short POSIX_SPAWN_SETSIGDEF = 0x04;
    static final short POSIX_SPAWN_SETSIGMASK = 0x08;

    static final int P_PID = 1;
    static final int WEXITED = 4;
    static final int WNOWAIT = 0x01000000;

    /** Bytes given to {@code fstat}, {@code posix_spawn_file_actions_t}, {@code posix_spawnattr_t}, {@code sigset_t} and {@code siginfo_t}: more than glibc's. */
    static final long STAT_BUFFER = 256;

    static final long FILE_ACTIONS_BUFFER = 256;
    static final long ATTR_BUFFER = 1024;
    static final long SIGSET_BUFFER = 256;
    static final long SIGINFO_BUFFER = 256;

    /** A failed call: its {@code errno} (or, for the {@code posix_spawn} family, its result). */
    static final class Failed extends IOException {
        private static final long serialVersionUID = 1L;

        final int errno;

        Failed(String call, int errno) {
            super(call + " failed (errno " + errno + ")");
            this.errno = errno;
        }
    }

    private static final Linker LINKER = Linker.nativeLinker();
    private static final StructLayout CAPTURE = Linker.Option.captureStateLayout();
    private static final VarHandle ERRNO = CAPTURE.varHandle(MemoryLayout.PathElement.groupElement("errno"));

    private static final FunctionDescriptor P_I = FunctionDescriptor.of(JAVA_INT, ADDRESS);
    private static final FunctionDescriptor P_P = FunctionDescriptor.of(JAVA_INT, ADDRESS, ADDRESS);
    private static final FunctionDescriptor P_INT = FunctionDescriptor.of(JAVA_INT, ADDRESS, JAVA_INT);

    /** The handles, looked up on first use. */
    private static final class Calls {
        static final MethodHandle OPENAT =
                capturing("openat", FunctionDescriptor.of(JAVA_INT, JAVA_INT, ADDRESS, JAVA_INT));
        static final MethodHandle FSTAT = capturing("fstat", FunctionDescriptor.of(JAVA_INT, JAVA_INT, ADDRESS));
        // fcntl(fd, cmd, ...): the third argument is variadic.
        @SuppressWarnings("restricted")
        static final MethodHandle FCNTL = LINKER.downcallHandle(
                find("fcntl").orElseThrow(),
                FunctionDescriptor.of(JAVA_INT, JAVA_INT, JAVA_INT, JAVA_INT),
                Linker.Option.firstVariadicArg(2),
                Linker.Option.captureCallState("errno"));

        static final MethodHandle CLOSE = plain("close", FunctionDescriptor.of(JAVA_INT, JAVA_INT));
        static final MethodHandle GETRLIMIT =
                capturing("getrlimit", FunctionDescriptor.of(JAVA_INT, JAVA_INT, ADDRESS));
        static final MethodHandle PIPE2 = capturing("pipe2", P_INT);
        static final MethodHandle KILL = capturing("kill", FunctionDescriptor.of(JAVA_INT, JAVA_INT, JAVA_INT));
        static final MethodHandle WAITID =
                capturing("waitid", FunctionDescriptor.of(JAVA_INT, JAVA_INT, JAVA_INT, ADDRESS, JAVA_INT));
        static final MethodHandle WAITPID =
                capturing("waitpid", FunctionDescriptor.of(JAVA_INT, JAVA_INT, ADDRESS, JAVA_INT));
        static final MethodHandle SPAWN = plain(
                "posix_spawn", FunctionDescriptor.of(JAVA_INT, ADDRESS, ADDRESS, ADDRESS, ADDRESS, ADDRESS, ADDRESS));
        static final MethodHandle FA_INIT = plain("posix_spawn_file_actions_init", P_I);
        static final MethodHandle FA_DESTROY = plain("posix_spawn_file_actions_destroy", P_I);
        static final MethodHandle FA_DUP2 =
                plain("posix_spawn_file_actions_adddup2", FunctionDescriptor.of(JAVA_INT, ADDRESS, JAVA_INT, JAVA_INT));
        static final MethodHandle FA_OPEN = plain(
                "posix_spawn_file_actions_addopen",
                FunctionDescriptor.of(JAVA_INT, ADDRESS, JAVA_INT, ADDRESS, JAVA_INT, JAVA_INT));
        static final MethodHandle ATTR_INIT = plain("posix_spawnattr_init", P_I);
        static final MethodHandle ATTR_DESTROY = plain("posix_spawnattr_destroy", P_I);
        static final MethodHandle ATTR_FLAGS =
                plain("posix_spawnattr_setflags", FunctionDescriptor.of(JAVA_INT, ADDRESS, JAVA_SHORT));
        static final MethodHandle ATTR_SIGMASK = plain("posix_spawnattr_setsigmask", P_P);
        static final MethodHandle ATTR_SIGDEFAULT = plain("posix_spawnattr_setsigdefault", P_P);
        static final MethodHandle SIGEMPTYSET = plain("sigemptyset", P_I);
        static final MethodHandle SIGFILLSET = plain("sigfillset", P_I);

        // Calling into libc is what this class is for.
        @SuppressWarnings("restricted")
        private static MethodHandle capturing(String name, FunctionDescriptor d) {
            return LINKER.downcallHandle(find(name).orElseThrow(), d, Linker.Option.captureCallState("errno"));
        }

        @SuppressWarnings("restricted")
        private static MethodHandle plain(String name, FunctionDescriptor d) {
            return LINKER.downcallHandle(find(name).orElseThrow(), d);
        }
    }

    /** glibc 2.34's {@code posix_spawn_file_actions_addclosefrom_np} and 2.29's {@code addchdir_np}, when this libc has them. */
    private static final class Optional2 {
        @SuppressWarnings("restricted")
        static final MethodHandle CLOSEFROM = find("posix_spawn_file_actions_addclosefrom_np")
                .map(a -> LINKER.downcallHandle(a, P_INT))
                .orElse(null);

        @SuppressWarnings("restricted")
        static final MethodHandle CHDIR = find("posix_spawn_file_actions_addchdir_np")
                .map(a -> LINKER.downcallHandle(a, P_P))
                .orElse(null);
    }

    private static Optional<MemorySegment> find(String name) {
        return LINKER.defaultLookup().find(name);
    }

    /** Why descriptors can't be handed to a child here, or empty when they can. */
    static Optional<String> unsupported() {
        if (PLATFORM == null) {
            return Optional.of("binding by descriptor isn't supported on " + System.getProperty("os.name") + " "
                    + System.getProperty("os.arch"));
        }
        if (find("posix_spawn_file_actions_addclosefrom_np").isEmpty()) {
            return Optional.of(
                    "this system's C library has no posix_spawn_file_actions_addclosefrom_np (glibc 2.34 or later)");
        }
        return Optional.empty();
    }

    private static Platform platform() throws IOException {
        Platform p = PLATFORM;
        if (p == null) {
            throw new IOException(unsupported().orElse("unsupported platform"));
        }
        return p;
    }

    private static int errno(MemorySegment capture) {
        return (int) ERRNO.get(capture, 0L);
    }

    private static IOException unexpected(Throwable t) {
        return t instanceof IOException io ? io : new IOException("a libc call failed: " + t, t);
    }

    /** How the JDK turns strings into path and argument bytes ({@code sun.jnu.encoding}); UTF-8 where it isn't said. */
    static final Charset NATIVE_CHARSET = nativeCharset();

    private static Charset nativeCharset() {
        for (String key : new String[] {"sun.jnu.encoding", "native.encoding"}) {
            String v = System.getProperty(key);
            if (v != null) {
                try {
                    return Charset.forName(v);
                } catch (IllegalArgumentException e) {
                    // The next one, then UTF-8.
                }
            }
        }
        return StandardCharsets.UTF_8;
    }

    /** {@code s} as a NUL-terminated C string in {@code arena}. */
    static MemorySegment cString(Arena arena, byte[] s) {
        MemorySegment m = arena.allocate(s.length + 1L);
        MemorySegment.copy(s, 0, m, JAVA_BYTE, 0, s.length);
        m.set(JAVA_BYTE, s.length, (byte) 0);
        return m;
    }

    /** {@code openat(dirfd, name, flags)}, retried on {@code EINTR}; never with {@code O_CREAT}. */
    static int openat(int dirfd, byte[] name, int flags) throws IOException {
        platform();
        try (Arena arena = Arena.ofConfined()) {
            MemorySegment capture = arena.allocate(CAPTURE);
            MemorySegment path = cString(arena, name);
            while (true) {
                int fd = (int) Calls.OPENAT.invokeExact(capture, dirfd, path, flags);
                if (fd >= 0) {
                    return fd;
                }
                int e = errno(capture);
                if (e != EINTR) {
                    throw new Failed("openat", e);
                }
            }
        } catch (Throwable t) {
            throw unexpected(t);
        }
    }

    /** {@code st_mode} of {@code fd}. */
    static int fstatMode(int fd) throws IOException {
        Platform p = platform();
        try (Arena arena = Arena.ofConfined()) {
            MemorySegment capture = arena.allocate(CAPTURE);
            MemorySegment st = arena.allocate(STAT_BUFFER, 8);
            if ((int) Calls.FSTAT.invokeExact(capture, fd, st) != 0) {
                throw new Failed("fstat", errno(capture));
            }
            return st.get(JAVA_INT, p.modeOffset());
        } catch (Throwable t) {
            throw unexpected(t);
        }
    }

    /** {@code fcntl(fd, F_DUPFD_CLOEXEC, min)}: a close-on-exec copy numbered {@code min} or above. */
    static int dupAbove(int fd, int min) throws IOException {
        platform();
        try (Arena arena = Arena.ofConfined()) {
            MemorySegment capture = arena.allocate(CAPTURE);
            int n = (int) Calls.FCNTL.invokeExact(capture, fd, F_DUPFD_CLOEXEC, min);
            if (n < 0) {
                throw new Failed("fcntl", errno(capture));
            }
            return n;
        } catch (Throwable t) {
            throw unexpected(t);
        }
    }

    static final int RLIMIT_NOFILE = 7;

    /** The soft limit on open descriptors ({@code getrlimit(RLIMIT_NOFILE)}); {@code Long.MAX_VALUE} when unlimited. */
    static long openFilesLimit() throws IOException {
        platform();
        try (Arena arena = Arena.ofConfined()) {
            MemorySegment capture = arena.allocate(CAPTURE);
            MemorySegment lim = arena.allocate(java.lang.foreign.ValueLayout.JAVA_LONG, 2);
            if ((int) Calls.GETRLIMIT.invokeExact(capture, RLIMIT_NOFILE, lim) != 0) {
                throw new Failed("getrlimit", errno(capture));
            }
            long soft = lim.getAtIndex(java.lang.foreign.ValueLayout.JAVA_LONG, 0);
            return soft < 0 ? Long.MAX_VALUE : soft;
        } catch (Throwable t) {
            throw unexpected(t);
        }
    }

    /** {@code close(fd)}; whether it returned 0. */
    static boolean close(int fd) {
        try {
            return (int) Calls.CLOSE.invokeExact(fd) == 0;
        } catch (Throwable t) {
            return false;
        }
    }

    /** {@code pipe2(fds, O_CLOEXEC)}: the read end, then the write end. */
    static int[] pipe() throws IOException {
        platform();
        try (Arena arena = Arena.ofConfined()) {
            MemorySegment capture = arena.allocate(CAPTURE);
            MemorySegment fds = arena.allocate(JAVA_INT, 2);
            if ((int) Calls.PIPE2.invokeExact(capture, fds, O_CLOEXEC) != 0) {
                throw new Failed("pipe2", errno(capture));
            }
            return new int[] {fds.getAtIndex(JAVA_INT, 0), fds.getAtIndex(JAVA_INT, 1)};
        } catch (Throwable t) {
            throw unexpected(t);
        }
    }

    /** {@code kill(pid, sig)}; {@code ESRCH} is ignored. */
    static void kill(int pid, int sig) throws IOException {
        platform();
        try (Arena arena = Arena.ofConfined()) {
            MemorySegment capture = arena.allocate(CAPTURE);
            if ((int) Calls.KILL.invokeExact(capture, pid, sig) != 0) {
                int e = errno(capture);
                if (e != ESRCH) {
                    throw new Failed("kill", e);
                }
            }
        } catch (Throwable t) {
            throw unexpected(t);
        }
    }

    /** Blocks until {@code pid} has ended, without reaping it ({@code waitid(P_PID, pid, WEXITED | WNOWAIT)}), retried on {@code EINTR}. */
    static void awaitEnd(int pid) throws IOException {
        platform();
        try (Arena arena = Arena.ofConfined()) {
            MemorySegment capture = arena.allocate(CAPTURE);
            MemorySegment info = arena.allocate(SIGINFO_BUFFER, 8);
            while (true) {
                if ((int) Calls.WAITID.invokeExact(capture, P_PID, pid, info, WEXITED | WNOWAIT) == 0) {
                    return;
                }
                int e = errno(capture);
                if (e != EINTR) {
                    throw new Failed("waitid", e);
                }
            }
        } catch (Throwable t) {
            throw unexpected(t);
        }
    }

    /** Reaps {@code pid}, which has ended: its wait status ({@code waitpid(pid, &status, 0)}), retried on {@code EINTR}. */
    static int reap(int pid) throws IOException {
        platform();
        try (Arena arena = Arena.ofConfined()) {
            MemorySegment capture = arena.allocate(CAPTURE);
            MemorySegment status = arena.allocate(JAVA_INT);
            while (true) {
                if ((int) Calls.WAITPID.invokeExact(capture, pid, status, 0) == pid) {
                    return status.get(JAVA_INT, 0);
                }
                int e = errno(capture);
                if (e != EINTR) {
                    throw new Failed("waitpid", e);
                }
            }
        } catch (Throwable t) {
            throw unexpected(t);
        }
    }

    /** What a child's stdin is. */
    sealed interface Stdin permits NullStdin, PipeStdin {}

    /** {@code /dev/null}. */
    record NullStdin() implements Stdin {}

    /** The read end of a pipe. */
    record PipeStdin(int fd) implements Stdin {}

    /**
     * {@code posix_spawn} of {@code argv} with exactly these descriptors: stdin, {@code stdout} as 1, {@code stderr} as 2,
     * {@code inherited[i]} as {@code 3 + i}, every other descriptor closed; signals unblocked and at their defaults; the
     * environment {@code envp}; the working folder {@code cwd}. The caller makes sure no {@code inherited} descriptor is
     * numbered below {@code 3 + inherited.length}, so no {@code dup2} overwrites one still to be copied.
     *
     * @return the child's pid
     */
    static int spawn(
            byte[] path, byte[][] argv, byte[][] envp, byte[] cwd, Stdin stdin, int stdout, int stderr, int[] inherited)
            throws IOException {
        platform();
        MethodHandle closeFrom = Optional2.CLOSEFROM;
        if (closeFrom == null) {
            throw new IOException(unsupported().orElse("no posix_spawn_file_actions_addclosefrom_np"));
        }
        try (Arena arena = Arena.ofConfined()) {
            MemorySegment fa = arena.allocate(FILE_ACTIONS_BUFFER, 16);
            MemorySegment attr = arena.allocate(ATTR_BUFFER, 16);
            check("posix_spawn_file_actions_init", (int) Calls.FA_INIT.invokeExact(fa));
            try {
                check("posix_spawnattr_init", (int) Calls.ATTR_INIT.invokeExact(attr));
                try {
                    MemorySegment none = arena.allocate(SIGSET_BUFFER, 16);
                    MemorySegment all = arena.allocate(SIGSET_BUFFER, 16);
                    check("sigemptyset", (int) Calls.SIGEMPTYSET.invokeExact(none));
                    check("sigfillset", (int) Calls.SIGFILLSET.invokeExact(all));
                    check("posix_spawnattr_setsigmask", (int) Calls.ATTR_SIGMASK.invokeExact(attr, none));
                    check("posix_spawnattr_setsigdefault", (int) Calls.ATTR_SIGDEFAULT.invokeExact(attr, all));
                    check("posix_spawnattr_setflags", (int) Calls.ATTR_FLAGS.invokeExact(
                            attr, (short) (POSIX_SPAWN_SETSIGDEF | POSIX_SPAWN_SETSIGMASK)));
                    switch (stdin) {
                        case NullStdin _ ->
                            check("posix_spawn_file_actions_addopen", (int) Calls.FA_OPEN.invokeExact(
                                    fa,
                                    0,
                                    cString(arena, "/dev/null".getBytes(StandardCharsets.US_ASCII)),
                                    O_RDONLY,
                                    0));
                        case PipeStdin p ->
                            check("posix_spawn_file_actions_adddup2", (int) Calls.FA_DUP2.invokeExact(fa, p.fd(), 0));
                    }
                    check("posix_spawn_file_actions_adddup2", (int) Calls.FA_DUP2.invokeExact(fa, stdout, 1));
                    check("posix_spawn_file_actions_adddup2", (int) Calls.FA_DUP2.invokeExact(fa, stderr, 2));
                    for (int i = 0; i < inherited.length; i++) {
                        check("posix_spawn_file_actions_adddup2", (int)
                                Calls.FA_DUP2.invokeExact(fa, inherited[i], 3 + i));
                    }
                    check("posix_spawn_file_actions_addclosefrom_np", (int)
                            closeFrom.invokeExact(fa, 3 + inherited.length));
                    if (Optional2.CHDIR != null) {
                        check("posix_spawn_file_actions_addchdir_np", (int)
                                Optional2.CHDIR.invokeExact(fa, cString(arena, cwd)));
                    }
                    MemorySegment pid = arena.allocate(JAVA_INT);
                    int rc = (int) Calls.SPAWN.invokeExact(
                            pid, cString(arena, path), fa, attr, strings(arena, argv), strings(arena, envp));
                    check("posix_spawn", rc);
                    return pid.get(JAVA_INT, 0);
                } finally {
                    int _ = (int) Calls.ATTR_DESTROY.invokeExact(attr);
                }
            } finally {
                int _ = (int) Calls.FA_DESTROY.invokeExact(fa);
            }
        } catch (Throwable t) {
            throw unexpected(t);
        }
    }

    private static void check(String call, int rc) throws Failed {
        if (rc != 0) {
            throw new Failed(call, rc);
        }
    }

    /** A NULL-terminated array of C strings. */
    private static MemorySegment strings(Arena arena, byte[][] values) {
        MemorySegment a = arena.allocate(ADDRESS, values.length + 1L);
        for (int i = 0; i < values.length; i++) {
            a.setAtIndex(ADDRESS, i, cString(arena, values[i]));
        }
        a.setAtIndex(ADDRESS, values.length, MemorySegment.NULL);
        return a;
    }
}
