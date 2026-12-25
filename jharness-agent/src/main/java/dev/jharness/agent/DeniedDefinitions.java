package dev.jharness.agent;

import dev.jharness.security.DenyList;
import java.util.stream.Stream;

/**
 * The skills, commands, functions and agents that the deny list names: they don't load, the user sees why, and nothing the
 * agent reads names them. A definition is matched by its path in its own folder ({@code reviewer}, {@code
 * reviewer/SKILL.md}, {@code deploy.md}), so a list that names the whole {@code .jharness} doesn't turn a project's
 * definitions off.
 */
final class DeniedDefinitions {

    /** What the user's lists say of one. */
    static final String WHY = "is on the deny list (files.deny), so it doesn't load";

    private DeniedDefinitions() {}

    /** Whether the list names a definition that is one file, such as {@code deploy.md}. */
    static boolean file(DenyList deny, String name) {
        return deny.denied(name);
    }

    /** Whether the list names a definition that is a folder, or one of the files it is made of. */
    static boolean folder(DenyList deny, String name, String... files) {
        return deny.denied(name) || Stream.of(files).anyMatch(f -> deny.denied(name + "/" + f));
    }

    /**
     * Refuses to save or delete one. The answer follows from the name alone, whether there is one or not, and is given before
     * anything of an existing one is read.
     */
    static void refuse(boolean denied, String what, String name) {
        if (denied) {
            throw new IllegalArgumentException("the " + what + " " + name
                    + " is on the deny list, so JHarness neither loads nor changes it; pick another name");
        }
    }
}
