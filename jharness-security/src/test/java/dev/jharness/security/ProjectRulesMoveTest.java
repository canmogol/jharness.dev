package dev.jharness.security;

import static org.junit.jupiter.api.Assertions.*;

import dev.jharness.events.Json;
import java.nio.file.Files;
import java.nio.file.Path;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 079: a move changes two paths, so saved rules allow it only when they allow both, and it never saves one. */
class ProjectRulesMoveTest {

    @TempDir
    Path tmp;

    static Operation move(String from, String to) {
        return new Operation(
                "moveFile",
                Operation.Kind.WRITE,
                "move " + from + " to " + to,
                Json.object().put("path", to).put("from", from).put("bytes", 1));
    }

    @Test
    void bothPathsOrNothing() throws Exception {
        ProjectRules r = ProjectRules.load(
                Files.createDirectories(tmp.resolve("home")), Files.createDirectories(tmp.resolve("ws")));
        assertNull(ProjectRules.ruleFor(move("a.txt", "b.txt")), "no rule from a move");
        r.add(new ProjectRules.Rule(Operation.Kind.WRITE, "b.txt"));
        assertFalse(r.allows(move("a.txt", "b.txt")), "a rule for the target alone doesn't let the source go");
        assertFalse(r.allows(move("b.txt", "a.txt")));
        r.add(new ProjectRules.Rule(Operation.Kind.WRITE, "a.txt"));
        assertTrue(r.allows(move("a.txt", "b.txt")));
        assertTrue(
                r.allows(new Operation(
                        "writeFile",
                        Operation.Kind.WRITE,
                        "write a.txt",
                        Json.object().put("path", "a.txt"))),
                "writes unchanged");
    }
}
