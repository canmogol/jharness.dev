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
import org.junit.jupiter.api.condition.EnabledOnOs;
import org.junit.jupiter.api.condition.OS;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

/**
 * Spec 228: on an HFS+ or exFAT volume, which ignores some characters in a name, a sandboxed child can't make the project's
 * {@code .jharness} under such a name. The volume is a small disk image of the test's own.
 */
@EnabledOnOs(OS.MAC)
class VolumeProjectFolderTest {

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

    /** The character ignored is given as {@code printf} writes its UTF-8. */
    @ParameterizedTest
    @CsvSource({"HFS+, .jhar\\xe2\\x80\\x8cness", "ExFAT, .jharness\\xef\\x80\\x80", "ExFAT, .jharness\\xef\\x80\\xaax"
    })
    void aChildCantMakeTheProjectFolderUnderANameTheVolumeTakesForIt(String type, String name) throws Exception {
        Path image = tmp.toRealPath().resolve("volume.dmg");
        Path volume = Files.createDirectories(tmp.toRealPath().resolve("volume"));
        assumeTrue(
                hdiutil("create", "-size", "8m", "-fs", type, "-volname", "jhtest", image.toString())
                        && hdiutil("attach", "-nobrowse", "-mountpoint", volume.toString(), image.toString()),
                "no " + type + " disk image here");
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
                    "#!/bin/bash\nn=$(printf '" + name + "')\nmkdir \"$n\" 2>/dev/null\n"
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
