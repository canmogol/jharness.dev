package dev.jharness.lsp;

import static org.junit.jupiter.api.Assertions.*;

import java.time.Duration;
import java.util.List;
import org.junit.jupiter.api.Test;

/** Spec 166, AC-02: memory and CPU time read without a process. */
class ProcessUsageTest {

    @Test
    void readsLinuxStatus() {
        assertEquals(
                12345L * 1024,
                ProcessUsage.linuxResident(List.of("Name:\tjava", "VmPeak:\t 99 kB", "VmRSS:\t   12345 kB")));
        assertEquals(-1, ProcessUsage.linuxResident(List.of("Name:\tzombie")));
        assertEquals(-1, ProcessUsage.linuxResident(List.of("VmRSS:\t kB")));
    }

    @Test
    void thisProcessUsesMemoryAndTime() {
        ProcessUsage.Reading r = ProcessUsage.of(ProcessHandle.current());
        String os = System.getProperty("os.name");
        if (os.startsWith("Linux") || os.startsWith("Mac")) {
            assertTrue(r.residentBytes() > 1 << 20, "resident: " + r.residentBytes());
        }
        assertTrue(r.cpu().compareTo(Duration.ZERO) > 0, "cpu: " + r.cpu());
        assertEquals(-1, ProcessUsage.resident(Long.MAX_VALUE), "no such process");
    }
}
