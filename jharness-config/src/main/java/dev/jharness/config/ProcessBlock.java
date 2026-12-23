package dev.jharness.config;

import static java.lang.foreign.ValueLayout.ADDRESS;
import static java.lang.foreign.ValueLayout.JAVA_INT;

import java.lang.foreign.Arena;
import java.lang.foreign.FunctionDescriptor;
import java.lang.foreign.Linker;
import java.lang.foreign.MemorySegment;

/**
 * Spec 228: on macOS the kernel gives any process of the same user the environment and arguments another was started with,
 * and no Seatbelt rule stops a sandboxed child from asking. It reads them from the memory where it put them at the start,
 * so {@link #hide} moves them elsewhere and clears that memory: a child finds the program's path and name, and no key. On
 * Linux a child has its own process namespace and sees no process outside it, so nothing is done there. Until
 * {@link #hide} ran, right at the start of {@code main}, another process can still read them.
 *
 * <p>This holds for the native binary. On a JVM, Java starts each child through a helper process of its own, which gets
 * the whole environment for a moment.
 *
 * <p>The downcall is registered for Native Image in this module's {@code reachability-metadata.json}.
 */
public final class ProcessBlock {

    private ProcessBlock() {}

    private static final Object LOCK = new Object();
    private static boolean hidden;

    /**
     * Clears what this process was started with from where other processes can read it. {@code getenv}, {@link Environment}
     * and the arguments {@code main} got work as before. Called first in {@code main}, before anything starts a process.
     *
     * @throws IllegalStateException if it can't be done; JHarness then doesn't start, as a build could read its keys
     */
    public static void hide() {
        synchronized (LOCK) {
            if (hidden || !System.getProperty("os.name", "").startsWith("Mac")) {
                return;
            }
            try {
                moveEnvironment();
                clearArguments();
            } catch (Throwable t) {
                throw new IllegalStateException("can't hide the environment from other processes: " + t, t);
            }
            hidden = true;
        }
    }

    /** {@code environ} points at copies from now on; the strings it pointed at are cleared. */
    @SuppressWarnings("restricted") // reads and writes this process's own environment
    private static void moveEnvironment() throws Throwable {
        MemorySegment environ = pointer("_NSGetEnviron").reinterpret(ADDRESS.byteSize());
        MemorySegment old = environ.get(ADDRESS, 0).reinterpret(Long.MAX_VALUE);
        int n = 0;
        while (old.getAtIndex(ADDRESS, n).address() != 0) {
            n++;
        }
        // For the life of the process: libc keeps pointers into it.
        MemorySegment copies = Arena.global().allocate(ADDRESS, n + 1L);
        for (int i = 0; i < n; i++) {
            MemorySegment s = string(old.getAtIndex(ADDRESS, i));
            copies.setAtIndex(ADDRESS, i, Arena.global().allocate(s.byteSize()).copyFrom(s));
        }
        environ.set(ADDRESS, 0, copies);
        for (int i = 0; i < n; i++) {
            string(old.getAtIndex(ADDRESS, i)).fill((byte) 0);
        }
    }

    /** Clears every argument but the program's name; {@code main} got its own copies. */
    @SuppressWarnings("restricted") // writes this process's own arguments
    private static void clearArguments() throws Throwable {
        int argc = pointer("_NSGetArgc").reinterpret(JAVA_INT.byteSize()).get(JAVA_INT, 0);
        MemorySegment argv = pointer("_NSGetArgv")
                .reinterpret(ADDRESS.byteSize())
                .get(ADDRESS, 0)
                .reinterpret(argc * ADDRESS.byteSize());
        for (int i = 1; i < argc; i++) {
            string(argv.getAtIndex(ADDRESS, i)).fill((byte) 0);
        }
    }

    /** The C string at {@code p} with its NUL. */
    @SuppressWarnings("restricted") // sized to its NUL
    private static MemorySegment string(MemorySegment p) {
        MemorySegment s = p.reinterpret(Long.MAX_VALUE);
        long n = 0;
        while (s.get(java.lang.foreign.ValueLayout.JAVA_BYTE, n) != 0) {
            n++;
        }
        return p.reinterpret(n + 1);
    }

    @SuppressWarnings("restricted") // libc's own accessors
    private static MemorySegment pointer(String accessor) throws Throwable {
        Linker linker = Linker.nativeLinker();
        var call = linker.downcallHandle(
                linker.defaultLookup().find(accessor).orElseThrow(), FunctionDescriptor.of(ADDRESS));
        return (MemorySegment) call.invokeExact();
    }
}
