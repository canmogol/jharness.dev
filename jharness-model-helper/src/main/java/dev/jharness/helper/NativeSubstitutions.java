package dev.jharness.helper;

import java.lang.foreign.Arena;
import java.lang.foreign.MemorySegment;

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

    // Native Image calls it in place of the target's own method, so it looks unused.
    @SuppressWarnings("UnusedMethod")
    @Substitute
    private static int sysctlInt(String name) {
        return Sysctl.read(name);
    }
}
