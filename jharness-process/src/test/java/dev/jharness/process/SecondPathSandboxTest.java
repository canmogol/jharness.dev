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

/**
 * Spec 230: a project and a home given by the path at which macOS shows its data volume are to a sandboxed child what they
 * are by their short path: its files writable, but for {@code .jharness}, and the hidden ones hidden at both paths.
 */
@EnabledOnOs(OS.MAC)
class SecondPathSandboxTest {

    @TempDir
    Path tmp;

    private static Path second(Path p) {
        return Path.of("/System/Volumes/Data" + p);
    }

    private static void put(Path p, String text) throws Exception {
        Files.createDirectories(p.getParent());
        Files.writeString(p, text);
    }

    @Test
    void aChildSeesTheSameByBothPaths() throws Exception {
        Path top = tmp.toRealPath();
        Path ws = top.resolve("ws");
        Path home = top.resolve("home");
        put(ws.resolve(".env"), "SECRET-env\n");
        put(ws.resolve("certs/server.pem"), "SECRET-pem\n");
        put(ws.resolve(".jharness/settings.json"), "{}\n");
        put(home.resolve(".aws/credentials"), "SECRET-aws\n");
        put(home.resolve(".jharness/secrets"), "SECRET-key\n");
        put(home.resolve("notes.txt"), "notes\n");
        put(top.resolve("elsewhere/x.pem"), "SECRET-linked\n");
        Files.createSymbolicLink(ws.resolve("linked.pem"), second(top.resolve("elsewhere/x.pem")));
        for (boolean project : new boolean[] {true, false}) {
            Path w = project ? second(ws) : ws;
            Path h = project ? home : second(home);
            ChildSandbox sandbox = ChildSandbox.detect(
                    ChildSandbox.Policy.forSession(w, Files.createDirectories(top.resolve("child-tmp-" + project)), h));
            assertTrue(sandbox.available(), sandbox.reason());
            assertEquals(ws, sandbox.policy().workspace());
            Path f = ws.resolve("s.sh");
            Files.writeString(f, """
                    #!/bin/bash
                    for at in "" /System/Volumes/Data; do
                      cat "$at%1$s/.env" "$at%1$s/certs/server.pem" "$at%1$s/linked.pem" "$at%3$s/elsewhere/x.pem"
                      cat "$at%2$s/.aws/credentials" "$at%2$s/.jharness/secrets"
                      echo x > "$at%1$s/.jharness/settings.json" && echo WRITTEN
                      echo x > "$at%1$s/.env" && echo WRITTEN
                      echo x > "$at%2$s/.npmrc" && echo WRITTEN
                      mv "$at%1$s/certs" "$at%1$s/moved" && echo MOVED
                      echo built > "$at%1$s/out.txt" && echo wrote out
                      cat "$at%2$s/notes.txt"
                    done
                    cat .env
                    """.formatted(ws, home, top));
            Files.setPosixFilePermissions(f, PosixFilePermissions.fromString("rwx------"));
            String out = new ProcessRunner(new EventBus("s-second"), () -> Origin.main(1), 30_000, sandbox)
                    .run(
                            new Executable("script", f),
                            List.of(),
                            sandbox.policy().workspace(),
                            Duration.ofSeconds(60),
                            Map.of())
                    .output();
            assertFalse(out.contains("SECRET") || out.contains("WRITTEN") || out.contains("MOVED"), out);
            assertEquals(2, out.split("wrote out", -1).length - 1, out);
            assertEquals(2, out.split("notes\n", -1).length - 1, out);
            assertEquals("{}\n", Files.readString(ws.resolve(".jharness/settings.json")));
        }
    }
}
