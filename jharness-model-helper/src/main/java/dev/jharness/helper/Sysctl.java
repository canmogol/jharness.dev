package dev.jharness.helper;

import java.lang.foreign.Arena;
import java.lang.foreign.FunctionDescriptor;
import java.lang.foreign.Linker;
import java.lang.foreign.MemorySegment;
import java.lang.foreign.ValueLayout;
import java.lang.invoke.MethodHandle;
import java.util.concurrent.atomic.AtomicInteger;

/** {@code sysctlbyname} through FFM, for the substitution in {@link Target_CpuTopology}. */
final class Sysctl {

    /** How many values were read this way, for the load line. */
    static final AtomicInteger READS = new AtomicInteger();

    private static volatile MethodHandle sysctlbyname;

    private Sysctl() {}

    // Calling into libc is what this class is for.
    @SuppressWarnings("restricted")
    static int read(String name) {
        try {
            MethodHandle h = sysctlbyname;
            if (h == null) {
                Linker linker = Linker.nativeLinker();
                h = linker.downcallHandle(
                        linker.defaultLookup().find("sysctlbyname").orElseThrow(),
                        FunctionDescriptor.of(
                                ValueLayout.JAVA_INT,
                                ValueLayout.ADDRESS,
                                ValueLayout.ADDRESS,
                                ValueLayout.ADDRESS,
                                ValueLayout.ADDRESS,
                                ValueLayout.JAVA_LONG));
                sysctlbyname = h;
            }
            try (Arena a = Arena.ofConfined()) {
                MemorySegment value = a.allocate(8, 8);
                MemorySegment size = a.allocate(ValueLayout.JAVA_LONG);
                size.set(ValueLayout.JAVA_LONG, 0, 8);
                int rc = (int) h.invokeExact(a.allocateFrom(name), value, size, MemorySegment.NULL, 0L);
                if (rc != 0) {
                    return -1;
                }
                READS.incrementAndGet();
                long len = size.get(ValueLayout.JAVA_LONG, 0);
                return len >= 8 ? (int) value.get(ValueLayout.JAVA_LONG, 0) : value.get(ValueLayout.JAVA_INT, 0);
            }
        } catch (Throwable t) {
            return -1;
        }
    }
}
