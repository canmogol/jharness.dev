package dev.jharness.agent;

import static org.junit.jupiter.api.Assertions.*;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import dev.jharness.config.Settings;
import dev.jharness.events.Event;
import dev.jharness.llm.ReplayProvider;
import dev.jharness.process.Executables;
import dev.jharness.security.Prompter;
import dev.jharness.testing.Await;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 137: session.started carries the branch, and git.branch follows the agent's git calls and outside changes. */
class BranchWatchTest {

    @TempDir
    Path tmp;

    /** Test setup only: git init and a first commit, outside ProcessRunner. */
    private static void git(Path dir, String... args) throws Exception {
        List<String> cmd = new java.util.ArrayList<>(
                List.of("git", "-C", dir.toString(), "-c", "user.name=t", "-c", "user.email=t@t"));
        cmd.addAll(List.of(args));
        Process p = new ProcessBuilder(cmd).redirectErrorStream(true).start();
        p.getInputStream().readAllBytes();
        assertEquals(0, p.waitFor(), String.join(" ", cmd));
    }

    private static List<Event> of(List<Event> events, String type) {
        return events.stream().filter(e -> e.type().equals(type)).toList();
    }

    @Test
    void theBranchStartsTheSessionAndChangesArePublishedOnce() throws Exception {
        Path home = Files.createDirectories(tmp.resolve("home"));
        Path ws = Files.createDirectories(tmp.resolve("shop/.git")).getParent();
        Files.writeString(ws.resolve(".git/HEAD"), "ref: refs/heads/master\n");
        List<Event> events = new CopyOnWriteArrayList<>();
        Path log;
        try (Session s = Session.open(
                home, ws, Settings.defaults(), Session.Access.prompter(op -> Prompter.Answer.ONCE), (bus, turns) -> {
                    bus.subscribe(events::add);
                    return ReplayProvider.ofReplies(List.of(), bus, turns);
                })) {
            Event started = of(events, "session.started").getFirst();
            assertEquals("master", started.body().get("branch").asText());
            assertFalse(started.body().get("detached").asBoolean());
            assertEquals(new GitHead.Head("master", false), s.gitHead());
            assertFalse(s.checkBranch(), "nothing changed: no event");
            Files.writeString(ws.resolve(".git/HEAD"), "3714d5d0a1b2c3d4e5f60718293a4b5c6d7e8f90\n");
            assertTrue(s.checkBranch());
            assertFalse(s.checkBranch());
            List<Event> changes = of(events, "git.branch");
            assertEquals(1, changes.size());
            assertEquals("3714d5d", changes.getFirst().body().get("branch").asText());
            assertTrue(changes.getFirst().body().get("detached").asBoolean());
            assertEquals("master", changes.getFirst().body().get("before").asText());
            assertEquals("host", changes.getFirst().source(), "a host-stamped envelope");
            log = s.logPath();
        }
        assertTrue(Files.readString(log).contains("\"type\":\"git.branch\""), "the change is in the session log");
    }

    @Test
    void outsideGitTheBranchIsNull() throws Exception {
        Path home = Files.createDirectories(tmp.resolve("home-n"));
        Path ws = Files.createDirectories(tmp.resolve("plain"));
        assumeTrue(GitHead.read(ws) == null, "the temporary folder is inside a repository");
        List<Event> events = new CopyOnWriteArrayList<>();
        try (Session s = Session.open(
                home, ws, Settings.defaults(), Session.Access.prompter(op -> Prompter.Answer.ONCE), (bus, turns) -> {
                    bus.subscribe(events::add);
                    return ReplayProvider.ofReplies(List.of(), bus, turns);
                })) {
            Event started = of(events, "session.started").getFirst();
            assertTrue(started.body().get("branch").isNull());
            assertNull(s.gitHead());
        }
    }

    /** AC-04: the agent's git switch shows at once; a switch made outside JHarness on the next timer tick. */
    @Test
    void theAgentsSwitchAndAnOutsideChangeArePickedUp() throws Exception {
        Path home = Files.createDirectories(tmp.resolve("home-w"));
        Path ws = Files.createDirectories(tmp.resolve("ws"));
        assumeTrue(Executables.resolve("git", ws).isPresent(), "git is installed");
        Files.writeString(ws.resolve("a.txt"), "a\n");
        git(ws, "init", "-q", "-b", "master");
        git(ws, "add", ".");
        git(ws, "commit", "-q", "-m", "init");
        List<Event> events = new CopyOnWriteArrayList<>();
        try (Session s = Session.open(
                home, ws, Settings.defaults(), Session.Access.prompter(op -> Prompter.Answer.ONCE), (bus, turns) -> {
                    bus.subscribe(events::add);
                    return ReplayProvider.ofReplies(
                            List.of(
                                    "```js\napi.git({op: 'switch', branch: 'feature-x', create: true})\n```",
                                    "Switched."),
                            bus,
                            turns);
                })) {
            // A long period, so only the agent's call can explain the first change.
            s.watchBranch(Duration.ofHours(1));
            s.loop().turn("switch", d -> {});
            Await.until(
                    "git.branch after the agent's switch",
                    () -> !of(events, "git.branch").isEmpty());
            assertEquals(
                    "feature-x",
                    of(events, "git.branch").getFirst().body().get("branch").asText());
            assertEquals("feature-x", s.gitHead().name());
        }
        events.clear();
        try (Session s = Session.open(
                home, ws, Settings.defaults(), Session.Access.prompter(op -> Prompter.Answer.ONCE), (bus, turns) -> {
                    bus.subscribe(events::add);
                    return ReplayProvider.ofReplies(List.of(), bus, turns);
                })) {
            s.watchBranch(Duration.ofMillis(50));
            git(ws, "switch", "-q", "master");
            Await.until(
                    "git.branch after an outside switch",
                    () -> !of(events, "git.branch").isEmpty());
            assertEquals("master", s.gitHead().name());
            Thread.sleep(300); // real time: several more ticks, which must publish nothing
            assertEquals(1, of(events, "git.branch").size(), "no event while nothing changes");
        }
    }
}
