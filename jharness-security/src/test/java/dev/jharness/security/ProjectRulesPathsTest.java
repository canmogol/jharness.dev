package dev.jharness.security;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.jharness.events.Json;
import java.nio.file.Files;
import java.nio.file.Path;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Spec 180 (D-229): an api.code edit of several files is allowed by saved rules only when each path has one, and saves none. */
class ProjectRulesPathsTest {

    @TempDir
    Path tmp;

    static Operation edit(String... paths) {
        ObjectNode d = Json.object();
        var a = d.putArray("paths");
        for (String p : paths) {
            a.add(p);
        }
        return new Operation("code", Operation.Kind.WRITE, "rename a to b", d.put("diff", ""));
    }

    @Test
    void everyPathOrNothing() throws Exception {
        ProjectRules r = ProjectRules.load(
                Files.createDirectories(tmp.resolve("home")), Files.createDirectories(tmp.resolve("ws")));
        assertNull(ProjectRules.ruleFor(edit("a.ts", "b.ts")), "an \"always\" saves no rule for several files");
        r.add(new ProjectRules.Rule(Operation.Kind.WRITE, "a.ts"));
        assertFalse(r.allows(edit("a.ts", "b.ts")), "a rule for one file doesn't let the other change");
        r.add(new ProjectRules.Rule(Operation.Kind.WRITE, "b.ts"));
        assertTrue(r.allows(edit("a.ts", "b.ts")));
        assertFalse(r.allows(edit()), "no paths, no rule");
        assertFalse(r.allows(new Operation(
                "code",
                Operation.Kind.WRITE,
                "x",
                Json.object().set("paths", Json.array().add(1)))));
    }
}
