package dev.jharness.process;

import static org.junit.jupiter.api.Assertions.*;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import dev.jharness.events.EventBus;
import dev.jharness.events.Origin;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledOnOs;
import org.junit.jupiter.api.condition.OS;
import org.junit.jupiter.api.io.TempDir;

/**
 * Spec 228: on an HFS+ volume, which ignores some invisible characters in a name, a sandboxed child can't make the project's
 * {@code .jharness} under such a name. The volume is a small disk image of the test's own.
 */
@EnabledOnOs(OS.MAC)
class HfsProjectFolderTest {

    @TempDir
    Path tmp;

    private static boolean hdiutil(String... args) throws Exception {
        List<String> argv = new java.util.ArrayList<>(List.of("/usr/bin/hdiutil"));
        argv.addAll(List.of(args));
        Process p = new ProcessBuilder(argv)
                .redirectErrorStream(true)
                .redirectOutput(ProcessBuilder.Redirect.DISCARD)
                .start();
        return p.waitFor(60, TimeUnit.SECONDS) && p.exitValue() == 0;
    }

    @Test
    void aChildCantMakeTheProjectFolderUnderANameHfsTakesForIt() throws Exception {
        Path image = tmp.toRealPath().resolve("hfs.dmg");
        Path volume = Files.createDirectories(tmp.toRealPath().resolve("volume"));
        assumeTrue(
                hdiutil("create", "-size", "8m", "-fs", "HFS+", "-volname", "jhtest", image.toString())
                        && hdiutil("attach", "-nobrowse", "-mountpoint", volume.toString(), image.toString()),
                "no HFS+ disk image here");
        try {
            Path ws = Files.createDirectories(volume.resolve("ws")).toRealPath();
            ChildSandbox sandbox = ChildSandbox.detect(ChildSandbox.Policy.forSession(
                    ws,
                    Files.createDirectories(tmp.resolve("child-tmp")).toRealPath(),
                    Files.createDirectories(tmp.resolve("home")).toRealPath()));
            assertTrue(sandbox.available(), sandbox.reason());
            Path f = ws.resolve("s.sh");
            Files.writeString(
                    f,
                    "#!/bin/bash\nn=$(printf '.jhar\\xe2\\x80\\x8cness')\nmkdir \"$n\" 2>/dev/null\n"
                            + "echo x > \"$n/settings.json\" && echo WRITTEN\nmkdir ok && echo made ok\n");
            Files.setPosixFilePermissions(f, PosixFilePermissions.fromString("rwx------"));
            String out = new ProcessRunner(new EventBus("s-hfs"), () -> Origin.main(1), 30_000, sandbox)
                    .run(new Executable("script", f), List.of(), ws, Duration.ofSeconds(60), Map.of())
                    .output();
            assertTrue(out.contains("made ok"), out);
            assertFalse(out.contains("WRITTEN"), out);
            assertFalse(Files.exists(ws.resolve(".jharness/settings.json")), out);
        } finally {
            hdiutil("detach", "-force", volume.toString());
        }
    }
}
