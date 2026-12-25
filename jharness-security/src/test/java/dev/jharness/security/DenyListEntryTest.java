package dev.jharness.security;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTimeoutPreemptively;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.time.Duration;
import java.util.List;
import org.junit.jupiter.api.Test;

/** Spec 220: whether a deny list names an entry of a folder, or only the folder as a whole. */
class DenyListEntryTest {

    private static boolean names(String glob, String path) {
        return new DenyList(List.of(glob)).namesEntry(".jharness/skills", path, true);
    }

    /** A project's list is read before the project is trusted, and each group doubles the choices. */
    @Test
    void manyBracesDontHoldUpTheAnswer() {
        String many = ".jharness/skills/*" + "{a,}".repeat(40);
        assertTimeoutPreemptively(Duration.ofSeconds(10), () -> assertTrue(names(many, "release")));
    }

    @Test
    void eachChoiceInBracesIsAskedByItself() {
        assertTrue(names(".jharness/{skills/*/*,skills/release}", "release"));
        assertFalse(names(".jharness/{skills/*/*,skills/release}", "other"));
        assertFalse(names(".jharness/{skills,commands}/**", "release"));
    }
}
