package dev.jharness.lsp;

import static java.lang.foreign.ValueLayout.ADDRESS;
import static java.lang.foreign.ValueLayout.JAVA_INT;
import static java.lang.foreign.ValueLayout.JAVA_LONG;

import java.io.IOException;
import java.lang.foreign.Arena;
import java.lang.foreign.FunctionDescriptor;
import java.lang.foreign.Linker;
import java.lang.foreign.MemorySegment;
import java.lang.invoke.MethodHandle;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;

/**
 * Spec 166 (D-202): the resident memory and CPU time of a language server's process tree, read without starting a process
 * (constitution Article IV): {@code /proc/PID/status} on Linux and {@code proc_pid_rusage} on macOS for memory, and
 * {@link ProcessHandle.Info#totalCpuDuration} for CPU time.
 */
final class ProcessUsage {

    private static final boolean LINUX = System.getProperty("os.name", "").startsWith("Linux");
    private static final boolean MAC = System.getProperty("os.name", "").startsWith("Mac");

    // struct rusage_info_v0: uint8_t ri_uuid[16]; then uint64_t fields. ri_resident_size is the 7th.
    private static final long RI_RESIDENT_SIZE_OFFSET = 16 + 6 * 8;
    private static final int RUSAGE_INFO_V0 = 0;
    private static final long RUSAGE_INFO_V0_SIZE = 16 + 12 * 8;

    private static volatile MethodHandle procPidRusage;

    /** One reading: bytes resident (-1 when unknown) and CPU time used (zero when unknown). */
    record Reading(long residentBytes, Duration cpu) {}

    private ProcessUsage() {}

    /** The process and its descendants, summed. */
    static Reading of(ProcessHandle root) {
        List<ProcessHandle> tree = new ArrayList<>();
        tree.add(root);
        try {
            root.descendants().forEach(tree::add);
        } catch (RuntimeException e) {
            // Only the root, then.
        }
        long rss = 0;
        boolean known = false;
        Duration cpu = Duration.ZERO;
        for (ProcessHandle p : tree) {
            long r = resident(p.pid());
            if (r >= 0) {
                rss += r;
                known = true;
            }
            cpu = cpu.plus(p.info().totalCpuDuration().orElse(Duration.ZERO));
        }
        return new Reading(known ? rss : -1, cpu);
    }

    /** Resident bytes of one process, or -1. */
    static long resident(long pid) {
        try {
            if (LINUX) {
                return linuxResident(Files.readAllLines(Path.of("/proc", Long.toString(pid), "status")));
            }
            if (MAC) {
                return macResident(pid);
            }
        } catch (IOException | RuntimeException e) {
            return -1;
        } catch (Throwable t) {
            return -1;
        }
        return -1;
    }

    /** {@code VmRSS} from a {@code /proc/PID/status} file's lines, in bytes, or -1. */
    static long linuxResident(List<String> status) {
        for (String line : status) {
            if (line.startsWith("VmRSS:")) {
                String digits = line.replaceAll("[^0-9]", "");
                return digits.isEmpty() ? -1 : Long.parseLong(digits) * 1024;
            }
        }
        return -1;
    }

    // Calling into libc is what this method is for.
    @SuppressWarnings("restricted")
    private static long macResident(long pid) throws Throwable {
        MethodHandle h = procPidRusage;
        if (h == null) {
            Linker linker = Linker.nativeLinker();
            h = linker.downcallHandle(
                    linker.defaultLookup().find("proc_pid_rusage").orElseThrow(),
                    FunctionDescriptor.of(JAVA_INT, JAVA_INT, JAVA_INT, ADDRESS));
            procPidRusage = h;
        }
        try (Arena arena = Arena.ofConfined()) {
            MemorySegment info = arena.allocate(RUSAGE_INFO_V0_SIZE, 8);
            int rc = (int) h.invokeExact((int) pid, RUSAGE_INFO_V0, info);
            return rc == 0 ? info.get(JAVA_LONG, RI_RESIDENT_SIZE_OFFSET) : -1;
        }
    }
}
