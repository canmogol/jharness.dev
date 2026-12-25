package dev.jharness.agent;

import dev.jharness.security.DenyList;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.util.List;
import java.util.stream.Stream;

/**
 * The skills, commands, functions and agents that the deny list names: they don't load, the user sees why, and nothing the
 * agent reads names them. The list names one by its path in the folder of its kind ({@code reviewer},
 * {@code reviewer/SKILL.md}, {@code deploy.md}), and a project's also by its path in the workspace
 * ({@code .jharness/skills/reviewer}), where file calls refuse it too. A list that names {@code .jharness} or the folder of a
 * kind as a whole keeps the agent out of the files and turns no definition off. The user's own files have no path in a
 * workspace.
 *
 * @param kind the folder of the definitions, such as {@code skills}
 * @param project whether they are a project's
 */
record DeniedDefinitions(DenyList deny, String kind, boolean project) {

    /** What the user's lists say of one. */
    static final String WHY = "is on the deny list (files.deny), so it doesn't load";

    /** Names of no definition, with nothing in common: a glob that takes both takes whatever is in the folder. */
    private static final List<String> ANY = List.of("k7", "wzvq9xh");

    static DeniedDefinitions of(DenyList deny, String kind, String scope) {
        return new DeniedDefinitions(deny, kind, scope.equals("project"));
    }

    /** Whether the list names this file or folder, by its path in the folder of its kind. */
    boolean names(String path) {
        if (deny.denied(path)) {
            return true;
        }
        String folder = ".jharness/" + kind + "/";
        // One glob at a time: a definition named by itself counts next to a glob for the whole folder.
        return project
                && deny.denied(folder + path)
                && deny.each().stream()
                        .anyMatch(g -> g.denied(folder + path) && !ANY.stream().allMatch(n -> g.denied(folder + n)));
    }

    /** Whether the list names the definition that is the folder {@code dir}, or one of {@code files} that it has. */
    boolean names(Path dir, String name, String... files) {
        return names(name) || Stream.of(files).anyMatch(f -> there(dir, f) && names(name + "/" + f));
    }

    /**
     * Whether a change is refused that writes {@code written} and removes the others of {@code files}. Of a file to write the
     * name alone decides, whether there is one or not. One to remove counts when it is there, as it does for loading.
     */
    boolean refuses(Path dir, String name, java.util.Collection<String> written, String... files) {
        return names(name)
                || Stream.of(files).anyMatch(f -> (written.contains(f) || there(dir, f)) && names(name + "/" + f));
    }

    private static boolean there(Path dir, String file) {
        return Files.exists(dir.resolve(file), LinkOption.NOFOLLOW_LINKS);
    }

    /** Refuses to save or delete one, before anything of an existing one is read. */
    static void refuse(boolean denied, String what, String name) {
        if (denied) {
            throw new IllegalArgumentException("the " + what + " " + name
                    + " is on the deny list, so JHarness neither loads nor changes it; pick another name");
        }
    }
}
