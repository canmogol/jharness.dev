package dev.jharness.lsp;

import static java.lang.foreign.ValueLayout.ADDRESS;
import static java.lang.foreign.ValueLayout.JAVA_INT;
import static java.lang.foreign.ValueLayout.JAVA_LONG;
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
import java.nio.file.InvalidPathException;
import java.nio.file.Path;
import java.util.Locale;

/**
 * Spec 203 (D-229, #312 D2): the few libc calls a non-blocking open needs ({@code openat}, {@code fstat}, {@code
 * fchmod}, {@code pread}, {@code close}), through the Foreign Function and Memory API, with each supported platform's
 * own constants: the {@code open} flags and {@code struct stat}'s layout differ between Linux on x86-64, Linux on
 * AArch64 and macOS on AArch64. Anywhere else {@link #PLATFORM} is null and nothing is opened.
 *
 * <p>Every call that can fail captures {@code errno} through {@link Linker.Option#captureCallState}. The descriptors are
 * registered for Native Image in this module's {@code reachability-metadata.json}.
 */
final class Posix {

    private Posix() {}

    /**
     * One platform's constants.
     *
     * @param statSize {@code sizeof(struct stat)}; a buffer of {@link #STAT_BUFFER} bytes is used, which is larger
     * @param dev32 whether {@code st_dev} is 32 bits (macOS) rather than 64 (Linux)
     * @param mode16 whether {@code st_mode} is 16 bits (macOS) rather than 32 (Linux)
     */
    record Platform(
            String name,
            int atFdcwd,
            int oWronly,
            int oNonblock,
            int oDirectory,
            int oNofollow,
            int oCloexec,
            int oNoctty,
            long statSize,
            long devOffset,
            boolean dev32,
            long inoOffset,
            long modeOffset,
            boolean mode16,
            long sizeOffset,
            int eloop,
            int eopnotsupp) {}

    /** Linux on x86-64: {@code asm/fcntl.h} and {@code struct stat} from {@code asm/stat.h}. */
    static final Platform LINUX_AMD64 = new Platform(
            "linux-amd64", -100, 01, 04000, 0200000, 0400000, 02000000, 0400, 144, 0, false, 8, 24, false, 48, 40, 95);

    /** Linux on AArch64: {@code arch/arm64} flags (O_DIRECTORY and O_NOFOLLOW differ from x86-64), the generic {@code struct stat}. */
    static final Platform LINUX_AARCH64 = new Platform(
            "linux-aarch64", -100, 01, 04000, 040000, 0100000, 02000000, 0400, 128, 0, false, 8, 16, false, 48, 40, 95);

    /** macOS on AArch64: {@code sys/fcntl.h} and the 64-bit-inode {@code struct stat}. */
    static final Platform MACOS_AARCH64 = new Platform(
            "macos-aarch64", -2, 0x1, 0x4, 0x100000, 0x100, 0x1000000, 0x20000, 144, 0, true, 8, 4, true, 96, 62, 102);

    /** The running platform's constants, or null where non-blocking opens aren't supported. */
    static final Platform PLATFORM = platform(System.getProperty("os.name", ""), System.getProperty("os.arch", ""));

    static Platform platform(String os, String arch) {
        String a = arch.toLowerCase(Locale.ROOT);
        boolean amd64 = a.equals("amd64") || a.equals("x86_64");
        boolean aarch64 = a.equals("aarch64") || a.equals("arm64");
        if (os.startsWith("Linux")) {
            return amd64 ? LINUX_AMD64 : aarch64 ? LINUX_AARCH64 : null;
        }
        if (os.startsWith("Mac") && aarch64) {
            return MACOS_AARCH64;
        }
        return null;
    }

    static final int ENOENT = 2;
    static final int EINTR = 4;
    static final int ENXIO = 6;
    static final int EACCES = 13;
    static final int EPERM = 1;
    static final int ENOTDIR = 20;

    static final int S_IFMT = 0170000;
    static final int S_IFIFO = 0010000;
    static final int S_IFCHR = 0020000;
    static final int S_IFDIR = 0040000;
    static final int S_IFBLK = 0060000;
    static final int S_IFREG = 0100000;
    static final int S_IFLNK = 0120000;
    static final int S_IFSOCK = 0140000;

    /** Bytes given to {@code fstat}: more than any supported platform's {@code struct stat}. */
    static final long STAT_BUFFER = 256;

    /** What {@code fstat} says of a descriptor. */
    record Stat(long dev, long ino, int mode, long size) {
        int type() {
            return mode & S_IFMT;
        }

        /** The {@code fileKey().toString()} the JDK gives the same file on Linux and macOS: {@code (dev=HEX,ino=DEC)}. */
        String javaFileKey() {
            return "(dev=" + Long.toHexString(dev) + ",ino=" + ino + ")";
        }
    }

    /** What a file type is called in a refusal. */
    static String kind(int type) {
        return switch (type) {
            case S_IFREG -> "a plain file";
            case S_IFDIR -> "a folder";
            case S_IFIFO -> "a FIFO";
            case S_IFCHR -> "a character device";
            case S_IFBLK -> "a block device";
            case S_IFSOCK -> "a socket";
            case S_IFLNK -> "a link";
            default -> "not a plain file";
        };
    }

    /** A failed call: its {@code errno}. */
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

    /** The handles, looked up on first use; their absence (an old libc) makes every open fail, closed. */
    private static final class Calls {
        static final MethodHandle OPENAT =
                capturing("openat", FunctionDescriptor.of(JAVA_INT, JAVA_INT, ADDRESS, JAVA_INT));
        // fcntl(fd, cmd, ...): the third argument is variadic, which matters on macOS on AArch64.
        @SuppressWarnings("restricted")
        static final MethodHandle FCNTL = LINKER.downcallHandle(
                LINKER.defaultLookup().find("fcntl").orElseThrow(),
                FunctionDescriptor.of(JAVA_INT, JAVA_INT, JAVA_INT, JAVA_INT),
                Linker.Option.firstVariadicArg(2),
                Linker.Option.captureCallState("errno"));

        static final MethodHandle FSTAT = capturing("fstat", FunctionDescriptor.of(JAVA_INT, JAVA_INT, ADDRESS));
        static final MethodHandle FCHMOD = capturing("fchmod", FunctionDescriptor.of(JAVA_INT, JAVA_INT, JAVA_INT));
        static final MethodHandle PREAD =
                capturing("pread", FunctionDescriptor.of(JAVA_LONG, JAVA_INT, ADDRESS, JAVA_LONG, JAVA_LONG));
        static final MethodHandle CLOSE = handle("close", FunctionDescriptor.of(JAVA_INT, JAVA_INT));

        // Calling into libc is what this class is for.
        @SuppressWarnings("restricted")
        private static MethodHandle capturing(String name, FunctionDescriptor d) {
            return LINKER.downcallHandle(
                    LINKER.defaultLookup().find(name).orElseThrow(), d, Linker.Option.captureCallState("errno"));
        }

        @SuppressWarnings("restricted")
        private static MethodHandle handle(String name, FunctionDescriptor d) {
            return LINKER.downcallHandle(LINKER.defaultLookup().find(name).orElseThrow(), d);
        }
    }

    private static Platform platform() throws IOException {
        Platform p = PLATFORM;
        if (p == null) {
            throw new IOException("non-blocking opens aren't supported on " + System.getProperty("os.name") + " "
                    + System.getProperty("os.arch"));
        }
        return p;
    }

    private static int errno(MemorySegment capture) {
        return (int) ERRNO.get(capture, 0L);
    }

    private static IOException unexpected(Throwable t) {
        return t instanceof IOException io ? io : new IOException("a libc call failed: " + t, t);
    }

    /**
     * {@code openat(dirfd, name, flags)}, retried on {@code EINTR}; never called with {@code O_CREAT}, so it takes no mode.
     *
     * @return the new descriptor
     * @throws Failed with its {@code errno}
     */
    static int openat(int dirfd, byte[] name, int flags) throws IOException {
        platform();
        try (Arena arena = Arena.ofConfined()) {
            MemorySegment capture = arena.allocate(CAPTURE);
            MemorySegment path = arena.allocate(name.length + 1L);
            MemorySegment.copy(name, 0, path, java.lang.foreign.ValueLayout.JAVA_BYTE, 0, name.length);
            path.set(java.lang.foreign.ValueLayout.JAVA_BYTE, name.length, (byte) 0);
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

    /** How the JDK turns path strings into bytes ({@code sun.jnu.encoding}); UTF-8 where it isn't said. */
    static final Charset PATH_CHARSET = pathCharset();

    private static Charset pathCharset() {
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

    /**
     * #325 review F1: the bytes the JDK uses for {@code path}, or null when its string doesn't give the same path back
     * (a byte that isn't valid text in the path encoding): such a name would be opened as another file, so it is refused.
     * Callers also check the opened descriptor's identity, which catches any other mismatch.
     */
    static byte[] pathBytes(Path path) {
        String s = path.toString();
        try {
            if (s.indexOf('\0') >= 0 || !path.getFileSystem().getPath(s).equals(path)) {
                return null;
            }
        } catch (InvalidPathException e) {
            // #325 re-review R1: under an ASCII path encoding (a C locale) a non-ASCII name doesn't map back; refuse it
            // as any other name that doesn't round-trip, so callers get their FileSystemException, not a runtime error.
            return null;
        }
        return s.getBytes(PATH_CHARSET);
    }

    static final int F_GETFL = 3;
    static final int F_SETFL = 4;

    /** #325 review F4: clears {@code O_NONBLOCK} on a plain file's descriptor, so reads never answer {@code EAGAIN}. */
    static void blocking(int fd, int oNonblock) throws IOException {
        platform();
        try (Arena arena = Arena.ofConfined()) {
            MemorySegment capture = arena.allocate(CAPTURE);
            int flags = (int) Calls.FCNTL.invokeExact(capture, fd, F_GETFL, 0);
            if (flags < 0) {
                throw new Failed("fcntl", errno(capture));
            }
            if ((int) Calls.FCNTL.invokeExact(capture, fd, F_SETFL, flags & ~oNonblock) != 0) {
                throw new Failed("fcntl", errno(capture));
            }
        } catch (Throwable t) {
            throw unexpected(t);
        }
    }

    /** {@code fstat(fd)}. */
    static Stat fstat(int fd) throws IOException {
        Platform p = platform();
        try (Arena arena = Arena.ofConfined()) {
            MemorySegment capture = arena.allocate(CAPTURE);
            MemorySegment st = arena.allocate(STAT_BUFFER, 8);
            int rc = (int) Calls.FSTAT.invokeExact(capture, fd, st);
            if (rc != 0) {
                throw new Failed("fstat", errno(capture));
            }
            long dev = p.dev32() ? st.get(JAVA_INT, p.devOffset()) : st.get(JAVA_LONG, p.devOffset());
            int mode = p.mode16() ? st.get(JAVA_SHORT, p.modeOffset()) & 0xffff : st.get(JAVA_INT, p.modeOffset());
            return new Stat(dev, st.get(JAVA_LONG, p.inoOffset()), mode, st.get(JAVA_LONG, p.sizeOffset()));
        } catch (Throwable t) {
            throw unexpected(t);
        }
    }

    /** {@code fchmod(fd, mode)}, retried on {@code EINTR}. */
    static void fchmod(int fd, int mode) throws IOException {
        platform();
        try (Arena arena = Arena.ofConfined()) {
            MemorySegment capture = arena.allocate(CAPTURE);
            while (true) {
                int rc = (int) Calls.FCHMOD.invokeExact(capture, fd, mode);
                if (rc == 0) {
                    return;
                }
                int e = errno(capture);
                if (e != EINTR) {
                    throw new Failed("fchmod", e);
                }
            }
        } catch (Throwable t) {
            throw unexpected(t);
        }
    }

    /** {@code pread(fd, into, into.byteSize(), offset)}, retried on {@code EINTR}: the bytes read, 0 at the end. */
    static long pread(int fd, MemorySegment into, long offset) throws IOException {
        platform();
        try (Arena arena = Arena.ofConfined()) {
            MemorySegment capture = arena.allocate(CAPTURE);
            while (true) {
                long n = (long) Calls.PREAD.invokeExact(capture, fd, into, into.byteSize(), offset);
                if (n >= 0) {
                    return n;
                }
                int e = errno(capture);
                if (e != EINTR) {
                    throw new Failed("pread", e);
                }
            }
        } catch (Throwable t) {
            throw unexpected(t);
        }
    }

    /**
     * {@code close(fd)}; callers may ignore a failure, as the descriptor is gone either way.
     *
     * @return whether it returned 0
     */
    static boolean close(int fd) {
        try {
            return (int) Calls.CLOSE.invokeExact(fd) == 0;
        } catch (Throwable t) {
            return false;
        }
    }
}
