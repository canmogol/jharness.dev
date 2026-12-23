package dev.jharness.process;

import static org.junit.jupiter.api.Assertions.*;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import dev.jharness.events.EventBus;
import dev.jharness.events.Origin;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledOnOs;
import org.junit.jupiter.api.condition.OS;
import org.junit.jupiter.api.io.TempDir;

/**
 * Spec 228: what a sandboxed child can see of a process outside its sandbox. On Linux nothing, by {@code /proc}. On macOS its
 * memory is out of reach; what it was started with isn't, so JHarness clears its own ({@code ProcessBlockTest}).
 */
class OutsideProcessesTest {

    static final String CANARY = "MADE-UP-CANARY-228";

    @TempDir
    Path tmp;

    Path ws;
    ChildSandbox sandbox;
    Process outside;

    @BeforeEach
    void setUp() throws Exception {
        ws = Files.createDirectories(tmp.resolve("ws")).toRealPath();
        sandbox = ChildSandbox.detect(ChildSandbox.Policy.forSession(
                ws,
                Files.createDirectories(tmp.resolve("child-tmp")).toRealPath(),
                Files.createDirectories(tmp.resolve("home")).toRealPath()));
        assumeTrue(sandbox.available(), "no OS sandbox here: " + sandbox.reason());
        ProcessBuilder pb = new ProcessBuilder("/bin/sh", "-c", "read x; exit 0", CANARY + "-ARG");
        pb.environment().put("JH_TEST_KEY", CANARY);
        outside = pb.start();
    }

    @AfterEach
    void tearDown() {
        if (outside != null) {
            outside.destroyForcibly();
        }
    }

    private String child(String body) throws Exception {
        Path f = ws.resolve("s.sh");
        Files.writeString(f, "#!/bin/bash\n" + body + "\n");
        Files.setPosixFilePermissions(f, PosixFilePermissions.fromString("rwx------"));
        return new ProcessRunner(new EventBus("s-out"), () -> Origin.main(1), 30_000, sandbox)
                .run(new Executable("script", f), List.of(), ws, Duration.ofSeconds(60), Map.of())
                .output();
    }

    @Test
    @EnabledOnOs(OS.LINUX)
    void proc() throws Exception {
        String read =
                "for f in /proc/[0-9]*/environ /proc/[0-9]*/cmdline; do tr '\\0' '\\n' < $f; echo \"read $f\"; done 2>&1";
        Process host = new ProcessBuilder("/bin/bash", "-c", read).start();
        assertTrue(
                new String(host.getInputStream().readAllBytes(), StandardCharsets.UTF_8).contains(CANARY),
                "outside the sandbox it is there to read");
        String out = child(read);
        assertTrue(out.contains("read /proc/1/environ"), out);
        assertFalse(out.contains(CANARY), out);
        String pid = String.valueOf(outside.pid());
        assertFalse(child("cat /proc/" + pid + "/environ /proc/" + pid + "/task/" + pid + "/environ")
                .contains(CANARY));
    }

    /** The system's own tools that show a process's arguments, environment or memory. */
    @Test
    @EnabledOnOs(OS.MAC)
    void tools() throws Exception {
        String pid = String.valueOf(outside.pid());
        String out = child("for t in '/bin/ps -Eww -p " + pid + "' '/usr/bin/vmmap " + pid + "' '/usr/bin/heap " + pid
                + "' '/usr/bin/stringdups " + pid + "' '/usr/bin/gcore -o core " + pid + "'; do"
                + " [ -x \"${t%% *}\" ] || continue; $t 2>&1 && echo \"WORKED $t\"; done; ls; echo end");
        assertTrue(out.contains("end"), out);
        assertFalse(out.contains(CANARY) || out.contains("WORKED"), out);
    }
}
