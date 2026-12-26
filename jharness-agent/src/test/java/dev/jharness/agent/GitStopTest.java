package dev.jharness.agent;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import dev.jharness.config.Settings;
import dev.jharness.events.Event;
import dev.jharness.llm.ReplayProvider;
import dev.jharness.process.Executables;
import dev.jharness.security.PermissionGate;
import dev.jharness.testing.Await;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Spec 234: what a turn stopped with Esc says of its git calls, to the user, to the agent and in {@code turn.completed}.
 * Real git, in the real OS sandbox, on a repository whose branches differ in so many files that a switch is still at work
 * when its first file has changed.
 */
@org.junit.jupiter.api.Timeout(120)
class GitStopTest {

    private static final int FILES = 20_000;
    private static final String HALF = "HEAD is on main, and files may be half changed: look at ";

    @TempDir
    Path tmp;

    Path ws;
    String git;
    final List<Event> events = new CopyOnWriteArrayList<>();
    ReplayProvider replay;

    private String git(String... args) throws Exception {
        List<String> cmd = new ArrayList<>(List.of(git));
        cmd.addAll(List.of(args));
        Process p = new ProcessBuilder(cmd)
                .directory(ws.toFile())
                .redirectErrorStream(true)
                .start();
        String out = new String(p.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
        assertEquals(0, p.waitFor(), String.join(" ", args) + ": " + out);
        return out.strip();
    }

    /** Branches {@code main}, checked out, and {@code other}, which differ in every file. */
    @BeforeEach
    void setUp() throws Exception {
        ws = Files.createDirectories(tmp.resolve("ws")).toRealPath();
        git = Executables.resolve("git", ws).orElseThrow().path().toString();
        git("init", "-q", "-b", "main");
        git("config", "user.name", "T");
        git("config", "user.email", "t@example.invalid");
        Process p = new ProcessBuilder(git, "fast-import", "--quiet")
                .directory(ws.toFile())
                .start();
        try (OutputStream in = new java.io.BufferedOutputStream(p.getOutputStream())) {
            for (String branch : List.of("main", "other")) {
                StringBuilder b = new StringBuilder("commit refs/heads/" + branch
                        + "\ncommitter T <t@example.invalid> 1700000000 +0000\ndata 1\nx\n"
                        + (branch.equals("other") ? "from refs/heads/main\n" : ""));
                for (int i = 0; i < FILES; i++) {
                    b.append(String.format("M 644 inline f%05d.txt\ndata %d\n%s\n", i, branch.length(), branch));
                }
                in.write(b.append('\n').toString().getBytes(StandardCharsets.UTF_8));
            }
        }
        assertEquals(0, p.waitFor());
        git("reset", "-q", "--hard");
    }

    private Session open(String... replies) throws Exception {
        Session s = Session.open(
                tmp.resolve("home"),
                ws,
                Settings.parse("{}", "t"),
                Session.Access.gate(PermissionGate.allowAll()),
                (bus, turns) -> replay = ReplayProvider.ofReplies(List.of(replies), bus, turns));
        s.bus().subscribe(events::add);
        return s;
    }

    private static String js(String code) {
        return "```js\n" + code + "\n```";
    }

    private boolean holds(int file, String text) {
        try {
            return Files.readString(ws.resolve(String.format("f%05d.txt", file)))
                    .equals(text);
        } catch (java.io.IOException e) {
            return false;
        }
    }

    /** Presses Esc once {@code when} is so. */
    private static TurnResult esc(Session s, java.util.function.BooleanSupplier when) throws Exception {
        CompletableFuture<TurnResult> f = CompletableFuture.supplyAsync(() -> s.turn("go", d -> {}));
        Await.until("the point to stop at", () -> when.getAsBoolean() || f.isDone());
        assertFalse(f.isDone(), () -> "the turn ended: " + f.join());
        s.loop().interrupt();
        return f.get(60, TimeUnit.SECONDS);
    }

    private JsonNode completed() {
        return events.stream()
                .filter(e -> e.type().equals("turn.completed") && e.agent().equals("main"))
                .reduce((a, b) -> b)
                .orElseThrow()
                .body();
    }

    private static String lastSaid(AgentLoop l) {
        return l.conversation().getLast().content();
    }

    private static final String SWITCH = "api.git({op: 'switch', branch: 'other'})";

    @Test
    void escDuringASwitchSaysWhatItLeft() throws Exception {
        try (Session s = open(js(SWITCH))) {
            TurnResult r = esc(s, () -> holds(0, "other"));
            assertEquals("refs/heads/main", git("symbolic-ref", "HEAD"), "the switch was still at work");
            assertEquals("Stopped step 1 while git ran; git was stopped.", r.notice());
            assertEquals(HALF + "git status before you go on.", r.after());
            assertTrue(completed().get("notice").asText().endsWith(r.after()));
            assertTrue(completed().get("gitMayHaveChangedFiles").asBoolean());
            assertEquals(0, completed().get("filesChanged").asInt());
            assertTrue(
                    lastSaid(s.loop())
                            .contains("The user stopped this code with Esc. git switch was stopped: " + HALF
                                    + "api.git({op: \"status\"}) before you go on."),
                    lastSaid(s.loop()));
            assertTrue(s.loop().lastTurnDiff().isEmpty());
            assertEquals(
                    "The agent's git switch may have changed files in the last turn, which /diff doesn't show: look at"
                            + " git status and git log.",
                    s.loop().lastTurnNote(""));
        }
    }

    @Test
    void escDuringASubagentsSwitchSaysItToo() throws Exception {
        try (Session s = open(js("api.spawnAgent('switch to other')"), js(SWITCH))) {
            TurnResult r = esc(s, () -> holds(0, "other"));
            assertEquals("Stopped while sub-1 worked; it was stopped too.", r.notice());
            assertEquals("sub-1's git switch was stopped: " + HALF + "git status before you go on.", r.after());
            assertTrue(completed().get("gitMayHaveChangedFiles").asBoolean());
            assertTrue(lastSaid(s.loop()).contains("sub-1's git switch was stopped: " + HALF), lastSaid(s.loop()));
            String sub = lastSaid(s.subagentLoop("sub-1"));
            assertTrue(sub.contains("Esc. git switch was stopped: " + HALF), sub);
        }
    }

    /** What the agent's own file calls changed is still told, and what a subagent's did. */
    @Test
    void escAfterASwitchWasDoneNamesIt() throws Exception {
        String wait = "\nconst t = Date.now(); while (Date.now() - t < 60000) {}";
        try (Session s = open(
                js(SWITCH + ";\napi.writeFile('a.txt', 'x');" + wait),
                js("api.git({op: 'switch', branch: 'other'});" + wait))) {
            TurnResult r = esc(s, () -> Files.exists(ws.resolve("a.txt")));
            assertEquals("Stopped step 1 while its code ran.", r.notice());
            assertEquals(
                    "The file change from this turn is kept; /undo reverts it. The agent's git switch may have changed"
                            + " files too, which /undo doesn't revert.",
                    r.after());
            assertEquals(1, completed().get("filesChanged").asInt());
            assertTrue(completed().get("gitMayHaveChangedFiles").asBoolean());
            assertTrue(lastSaid(s.loop()).contains("Before that its git switch had ended."), lastSaid(s.loop()));
            // The branch is there already now, so this switch changes nothing.
            long calls = calls();
            r = esc(s, () -> calls() > calls);
            assertEquals("No files changed.", r.after());
            assertFalse(completed().has("gitMayHaveChangedFiles"), completed().toString());
        }
    }

    private long calls() {
        return events.stream().filter(e -> e.type().equals("api.call")).count();
    }

    @Test
    void escDuringARestoreCountsTheFilesItChanged() throws Exception {
        // Of the 1,000 files a restore may change, enough take long enough.
        byte[] mine = new byte[300_000];
        for (int i = 0; i < 400; i++) {
            Files.write(ws.resolve(String.format("f%05d.txt", i)), mine);
        }
        try (Session s = open(js("api.git({op: 'restore', paths: ['.']})"))) {
            TurnResult r = esc(s, () -> holds(0, "main"));
            int changed = completed().get("filesChanged").asInt();
            assertTrue(changed > 0, r.after());
            assertEquals(TurnStop.filesLine(changed, 1), r.after());
            assertFalse(completed().has("gitMayHaveChangedFiles"));
            if (changed < 400) {
                assertTrue(
                        lastSaid(s.loop()).contains("git restore was stopped: " + changed + " of 400 files"),
                        lastSaid(s.loop()));
            }
            assertTrue(s.loop().undo(false).done());
            for (int i = 0; i < 400; i++) {
                assertArrayEquals(mine, Files.readAllBytes(ws.resolve(String.format("f%05d.txt", i))));
            }
        }
    }

    /** The copies are saved before git starts: nothing is restored without its copy, and none of them stays. */
    @Test
    void escWhileCopiesAreSavedRestoresNothing() throws Exception {
        for (int i = 0; i < 400; i++) {
            Files.write(ws.resolve(String.format("f%05d.txt", i)), new byte[1_000_000]);
        }
        try (Session s = open(js("api.git({op: 'restore', paths: ['.']})"))) {
            TurnResult r = esc(s, () -> events.stream().anyMatch(e -> e.type().equals("checkpoint.saved")));
            long saved = events.stream()
                    .filter(e -> e.type().equals("checkpoint.saved"))
                    .count();
            assertTrue(saved < 400, "it went on to save all");
            assertEquals("Stopped step 1 while its code ran.", r.notice());
            assertEquals("No files changed.", r.after());
            assertTrue(
                    lastSaid(s.loop()).contains("with Esc. git restore was stopped: Nothing was changed."),
                    lastSaid(s.loop()));
            assertEquals(400, git("status", "--porcelain").lines().count());
            assertTrue(s.loop().lastTurnDiff().isEmpty());
            try (var copies = Files.walk(tmp.resolve("home/.jharness/checkpoints"))) {
                assertEquals(
                        List.of(),
                        copies.filter(p -> p.getParent().endsWith("blobs")).toList());
            }
        }
    }
}
