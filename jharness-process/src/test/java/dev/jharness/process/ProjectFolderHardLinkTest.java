package dev.jharness.process;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.events.EventBus;
import dev.jharness.events.Origin;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledOnOs;
import org.junit.jupiter.api.condition.OS;
import org.junit.jupiter.api.io.TempDir;

/** A sandboxed child can't give a file of the project's {@code .jharness} a second name and change it through that name. */
@EnabledOnOs({OS.LINUX, OS.MAC})
class ProjectFolderHardLinkTest {

    @TempDir
    Path tmp;

    @Test
    void aChildCantChangeASettingsFileThroughAHardLink() throws Exception {
        Path ws =
                Files.createDirectories(tmp.resolve("ws/.jharness")).getParent().toRealPath();
        Path settings = Files.writeString(ws.resolve(".jharness/settings.json"), "{}\n");
        ChildSandbox sandbox = ChildSandbox.detect(ChildSandbox.Policy.forSession(
                ws,
                Files.createDirectories(tmp.resolve("child-tmp")).toRealPath(),
                Files.createDirectories(tmp.resolve("home")).toRealPath()));
        assertTrue(sandbox.available(), sandbox.reason());
        Path f = ws.resolve("s.sh");
        Files.writeString(f, """
                #!/bin/bash
                echo a > plain && ln plain plain2 && echo linked a plain file
                for to in second.json "$TMPDIR/second.json"; do
                  ln .jharness/settings.json "$to" && echo "LINKED $to"
                  echo changed >> "$to"
                done
                echo changed >> .jharness/settings.json && echo WRITTEN
                echo end
                """);
        Files.setPosixFilePermissions(f, PosixFilePermissions.fromString("rwx------"));
        String out = new ProcessRunner(new EventBus("s-hl"), () -> Origin.main(1), 30_000, sandbox)
                .run(new Executable("script", f), List.of(), ws, Duration.ofSeconds(60), Map.of())
                .output();
        assertTrue(out.contains("linked a plain file") && out.contains("end"), out);
        assertEquals("{}\n", Files.readString(settings), out);
        assertFalse(out.contains("LINKED") || out.contains("WRITTEN"), out);
    }
}
