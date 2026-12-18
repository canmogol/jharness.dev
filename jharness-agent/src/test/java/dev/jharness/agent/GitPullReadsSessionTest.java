package dev.jharness.agent;

import static org.junit.jupiter.api.Assertions.*;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import com.fasterxml.jackson.databind.JsonNode;

import dev.jharness.config.Settings;
import dev.jharness.events.SessionLog;
import dev.jharness.llm.ReplayProvider;
import dev.jharness.process.Executables;
import dev.jharness.security.Operation;
import dev.jharness.security.Prompter;

/**
 * Spec 200, AC-04, AC-07, AC-09: {@code prList} and {@code prView} through {@code api.git} in a session. They are git
 * reads, so no git question is asked; the request goes to the egress proxy, whose network rules decide the API host
 * (denied here, so nothing leaves the machine); the token never reaches the log; offline mode refuses both.
 */
class GitPullReadsSessionTest {

    @TempDir
    Path tmp;
    ReplayProvider replay;

    private Path home() throws Exception {
        Path home = Files.createDirectories(tmp.resolve("home"));
        Path f = Files.createDirectories(home.resolve(".jharness")).resolve("secrets");
        Files.writeString(f, "GH_200=tok-gh-200-secret\n");
        Files.setPosixFilePermissions(f, PosixFilePermissions.fromString("rw-------"));
        return home;
    }

    private Path repo() throws Exception {
        var git = Executables.resolve("git", tmp);
        assumeTrue(git.isPresent(), "no git");
        Path ws = Files.createDirectories(tmp.resolve("ws"));
        for (List<String> cmd : List.of(List.of("init", "-q", "-b", "main"), List.of("remote", "add", "origin", "https://github.com/acme/menu.git"))) {
            List<String> argv = new java.util.ArrayList<>(List.of(git.get().path().toString()));
            argv.addAll(cmd);
            assertEquals(0, new ProcessBuilder(argv).directory(ws.toFile()).start().waitFor());
        }
        return ws;
    }

    static final String CODE = "```js\nconst out = [];\nfor (const r of [{op: 'prList'}, {op: 'prView', number: 3}]) {\n"
            + "  try { out.push(api.git(r)); } catch (e) { out.push('ERR ' + e.message); }\n}\nout.join('\\n')\n```";

    @Test
    void readsDontAskAndTheTokenStaysOutOfTheLog() throws Exception {
        Path home = home();
        Path ws = repo();
        List<Operation> asked = new CopyOnWriteArrayList<>();
        Path log;
        try (Session s = Session.open(home, ws, Settings.parse("{\"git\":{\"credentials\":{\"github.com/acme\":\"GH_200\"}}}", "t"),
                Session.Access.prompter(op -> {
                    asked.add(op);
                    return Prompter.Answer.DENY;
                }).trusted(true),
                (bus, turns) -> replay = ReplayProvider.ofReplies(List.of(CODE, "done"), bus, turns))) {
            s.loop().turn("which pull requests are open?", d -> {});
            log = s.logPath();
        }
        String result = replay.requests().get(1).messages().getLast().content();
        assertTrue(asked.stream().noneMatch(o -> o.kind() == Operation.Kind.GIT_READ || o.kind() == Operation.Kind.GIT_WRITE), asked.toString());
        assertEquals(2, result.split("ERR ", -1).length - 1, "both reads stopped at the proxy, not before: " + result);
        assertTrue(result.contains("api.github.com"), result);
        assertFalse(result.contains("tok-gh-200-secret"), result);
        List<JsonNode> events = SessionLog.read(log);
        assertTrue(events.stream().filter(e -> e.get("type").asText().equals("api.call")).anyMatch(e -> e.toString().contains("\"git\"")), "api.call");
        assertTrue(events.stream().noneMatch(e -> e.get("type").asText().equals("permission.asked") && e.toString().contains("\"git")));
        assertFalse(events.toString().contains("tok-gh-200-secret"), "no token in the log");
    }

    @Test
    void offlineModeRefusesBoth() throws Exception {
        Path home = home();
        Path ws = repo();
        try (Session s = Session.open(home, ws, Settings.parse("{\"offline\": true, \"git\":{\"credentials\":{\"github.com/acme\":\"GH_200\"}}}", "t"),
                Session.Access.prompter(op -> Prompter.Answer.DENY).trusted(true),
                (bus, turns) -> replay = ReplayProvider.ofReplies(List.of(CODE, "done"), bus, turns))) {
            s.loop().turn("which pull requests are open?", d -> {});
        }
        String result = replay.requests().get(1).messages().getLast().content();
        assertTrue(result.contains("offline mode: git prList needs the network") && result.contains("offline mode: git prView needs the network"),
                result);
    }
}
