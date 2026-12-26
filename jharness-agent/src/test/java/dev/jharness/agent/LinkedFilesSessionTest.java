package dev.jharness.agent;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.config.Settings;
import dev.jharness.llm.ReplayProvider;
import dev.jharness.security.LinkedFiles;
import dev.jharness.security.PermissionGate;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * One {@link LinkedFiles} for a session: what is added to its sandbox's list is hidden from the main agent, its subagents,
 * the instruction files and mentions, and from no other session.
 */
class LinkedFilesSessionTest {

    private static final String SETTINGS = "{\"instructions\":[\"AGENTS.md\",\"docs/STYLE.md\"],\"models\":{"
            + "\"b\":{\"provider\":\"openai-compatible\",\"baseUrl\":\"http://127.0.0.1:1/v1\",\"model\":\"q\","
            + "\"instructions\":[\"CLAUDE.md\",\"docs/STYLE.md\"]}}}";

    @TempDir
    Path tmp;

    Path home;
    Path ws;
    ReplayProvider replay;

    @BeforeEach
    void plant() throws Exception {
        home = Files.createDirectories(tmp.resolve("home")).toRealPath();
        ws = Files.createDirectories(tmp.resolve("ws")).toRealPath();
        for (String f : List.of("AGENTS.md", "CLAUDE.md", "docs/STYLE.md", "web/AGENTS.md", "web/a.txt", "dev.txt")) {
            Files.createDirectories(ws.resolve(f).getParent());
            Files.writeString(ws.resolve(f), "TEXT of " + f);
        }
    }

    private Session open(String... replies) throws Exception {
        return Session.open(
                home,
                ws,
                Settings.parse(SETTINGS, "t"),
                Session.Access.gate(PermissionGate.allowAll()),
                (bus, turns) -> replay = ReplayProvider.ofReplies(List.of(replies), bus, turns));
    }

    /** The list as the session's sandbox has it. */
    private static LinkedFiles list(Session s) {
        return s.dictationRunner().sandbox().policy().linked();
    }

    /** The reload runs on a thread of its own; its event says that it is done. */
    static void reload(Session s) throws Exception {
        CountDownLatch done = new CountDownLatch(1);
        s.bus().subscribe(e -> {
            if (e.type().equals("extensions.reloaded")) {
                done.countDown();
            }
        });
        s.reloadExtensions("terminal");
        assertTrue(done.await(60, TimeUnit.SECONDS), "no extensions.reloaded");
    }

    private static String js(String code) {
        return "```js\n" + code + "\n```";
    }

    private String last(int request) {
        return replay.requests().get(request).messages().getLast().content();
    }

    @Test
    void theMainAgentAndSubagentsShareIt() throws Exception {
        try (Session s = open(
                js("api.readFile('dev.txt')"),
                js("api.spawnAgent({task: 'read it'})"),
                js("api.readFile('dev.txt')"),
                "sub done",
                js("JSON.stringify(api.listFiles({}))"),
                "done")) {
            list(s).add(ws.resolve("dev.txt"));
            s.loop().turn("go", d -> {});
            assertTrue(last(1).contains("hidden from the agent"), last(1));
            assertTrue(last(3).contains("hidden from the agent"), "a subagent: " + last(3));
            assertTrue(last(5).contains("web/a.txt") && !last(5).contains("dev.txt"), last(5));
            var m = s.mentions("@dev.txt");
            assertTrue(m.attached().isEmpty(), m.toString());
        }
    }

    /** What a folder holds decides whether it can be deleted; the refusal doesn't name the file. */
    @Test
    void aFolderWithOneIsNotDeleted() throws Exception {
        try (Session s = open(js("api.deleteFolder('web')"), js("api.deleteFolder('docs')"), "done")) {
            list(s).add(ws.resolve("web/a.txt"));
            s.loop().turn("go", d -> {});
            assertTrue(last(1).contains("can't be deleted") && !last(1).contains("a.txt"), last(1));
        }
        assertTrue(Files.exists(ws.resolve("web/AGENTS.md")));
        assertFalse(Files.exists(ws.resolve("docs")));
    }

    @Test
    void anotherSessionHasItsOwn() throws Exception {
        try (Session a = open("one")) {
            list(a).add(ws.resolve("dev.txt"));
        }
        try (Session b = open(js("api.readFile('dev.txt')"), "done")) {
            assertEquals(List.of(), list(b).paths());
            b.loop().turn("go", d -> {});
            assertTrue(last(1).contains("TEXT of dev.txt"), last(1));
        }
    }

    /** Instruction files after a reload, on another profile, in a subfolder and for a subagent. */
    @Test
    void instructionFilesAskIt() throws Exception {
        try (Session s =
                open(js("api.readFile('web/a.txt')"), "done", js("api.spawnAgent({task: 'say hi'})"), "hi", "done")) {
            assertEquals(List.of("AGENTS.md", "docs/STYLE.md"), s.instructions().names());
            list(s).add(ws.resolve("docs"));
            list(s).add(ws.resolve("web/AGENTS.md"));
            reload(s);
            assertEquals(List.of("AGENTS.md"), s.instructions().names());
            assertEquals("docs/STYLE.md", s.instructions().refused().getFirst().path());
            s.loop().turn("go", d -> {});
            assertFalse(last(1).contains("TEXT of web/AGENTS.md"), last(1));
            s.loop().turn("sub", d -> {});
            String sub = replay.requests().get(3).system();
            assertTrue(sub.contains("TEXT of AGENTS.md"), sub);
            assertFalse(sub.contains("TEXT of docs/STYLE.md"), sub);
            s.switchModel("b");
            assertEquals(List.of("CLAUDE.md"), s.instructions().names());
        }
    }
}
