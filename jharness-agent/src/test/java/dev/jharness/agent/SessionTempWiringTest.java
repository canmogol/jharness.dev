package dev.jharness.agent;

import dev.jharness.config.Settings;
import dev.jharness.llm.ReplayProvider;
import dev.jharness.security.Prompter;
import dev.jharness.testing.Await;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 228: a session locks its temp folder, and its start removes what a killed session left. */
class SessionTempWiringTest {

    @TempDir
    Path tmp;

    @Test
    void aStartRemovesAKilledSessionsFolder() throws Exception {
        Path left = Files.createTempDirectory("jharness-");
        Files.createDirectories(left.resolve("tmp/build"));
        Files.writeString(left.resolve("tmp/build/a.o"), "x");
        Files.writeString(left.resolve(SessionTemp.LOCK), "");
        Path home = Files.createDirectories(tmp.resolve("home"));
        Path ws = Files.createDirectories(tmp.resolve("ws")).toRealPath();
        try (Session s = Session.open(
                home,
                ws,
                Settings.defaults(),
                Session.Access.prompter(op -> Prompter.Answer.DENY),
                (bus, turns) -> ReplayProvider.ofReplies(List.of("done"), bus, turns))) {
            s.loop().turn("hello", d -> {});
            Await.until("the leftover to go", () -> !Files.exists(left));
        }
    }
}
