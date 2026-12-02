package dev.jharness.helper;

import java.lang.foreign.Arena;
import java.lang.foreign.FunctionDescriptor;
import java.lang.foreign.Linker;
import java.lang.foreign.MemorySegment;
import java.lang.foreign.ValueLayout;
import java.lang.invoke.MethodHandle;
import java.util.concurrent.atomic.AtomicInteger;

import com.oracle.svm.core.annotate.Substitute;
import com.oracle.svm.core.annotate.TargetClass;

/**
 * Native image only (spec 074, kept by spec 075). The Rust kernel opens its memory with {@code Arena.ofShared()}. Native Image can't
 * combine shared arenas with the Vector API that the Java parts of ModelJars need, and its error message suggests
 * {@code Arena.ofAuto()} instead. So in this image {@code ofShared()} returns an arena that allocates from an automatic
 * arena: the memory is freed by the garbage collector when nothing refers to it, and {@code close()} does nothing.
 */
@TargetClass(Arena.class)
final class Target_java_lang_foreign_Arena {

    @Substitute
    static Arena ofShared() {
        return new AutoArena();
    }
}

/** An arena backed by {@code Arena.ofAuto()}, which any thread may use; closing it is left to the garbage collector. */
final class AutoArena implements Arena {

    private final Arena auto = Arena.ofAuto();

    @Override
    public MemorySegment allocate(long byteSize, long byteAlignment) {
        return auto.allocate(byteSize, byteAlignment);
    }

    @Override
    public MemorySegment.Scope scope() {
        return auto.scope();
    }

    @Override
    public void close() {
        // Freed by the garbage collector once unreachable.
    }
}

/**
 * On macOS vectors-core reads CPU counts by running {@code /usr/sbin/sysctl} (constitution Article IV). In this image
 * that method calls libc's {@code sysctlbyname} through FFM instead, so the helper starts no process.
 */
@TargetClass(className = "com.integrallis.vectors.core.CpuTopology")
final class Target_CpuTopology {

    @Substitute
    private static int sysctlInt(String name) {
        return Sysctl.read(name);
    }
}

/** {@code sysctlbyname} through FFM, for the substitution above. */
final class Sysctl {

    /** How many values were read this way, for the load line. */
    static final AtomicInteger READS = new AtomicInteger();

    private static volatile MethodHandle sysctlbyname;

    private Sysctl() {}

    static int read(String name) {
        try {
            MethodHandle h = sysctlbyname;
            if (h == null) {
                Linker linker = Linker.nativeLinker();
                h = linker.downcallHandle(linker.defaultLookup().find("sysctlbyname").orElseThrow(),
                        FunctionDescriptor.of(ValueLayout.JAVA_INT, ValueLayout.ADDRESS, ValueLayout.ADDRESS, ValueLayout.ADDRESS,
                                ValueLayout.ADDRESS, ValueLayout.JAVA_LONG));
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
