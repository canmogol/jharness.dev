package dev.jharness.config;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;

/**
 * Whether a workspace's {@code .jharness} folder is really the user's own {@code ~/.jharness}, as it is when the workspace
 * is the home folder. The user's files must not be read a second time as the project's: they would get a project's limits,
 * which turned the user's own tools off, and hooks would run twice.
 *
 * <p>A yes only ever leaves the project's side out; it gives nothing to files a project brought. Files are compared by
 * identity, so links and other spellings of the path count, and whatever can't be compared stays the project's, the
 * untrusted side.
 */
public final class ProjectFolder {

    private ProjectFolder() {}

    /**
     * @param kind the file or folder inside {@code .jharness}, such as {@code tools} or {@code settings.json}
     * @return whether the workspace's {@code .jharness/KIND} is the user's own
     */
    public static boolean isUsers(Path home, Path workspace, String kind) {
        if (home == null || workspace == null) {
            return false;
        }
        Path users = home.resolve(".jharness");
        Path project = workspace.resolve(".jharness");
        return same(home, workspace) || same(users, project) || same(users.resolve(kind), project.resolve(kind));
    }

    /**
     * Whether a save for the project lands in the user's own folder, so it is a save for every project and must be named as
     * one. Not through a link in the workspace: a project could plant one, and the stores refuse to write through it.
     */
    public static boolean savesToUsers(Path home, Path workspace, String kind) {
        Path project = workspace.resolve(".jharness");
        return isUsers(home, workspace, kind)
                && !Files.isSymbolicLink(project)
                && !Files.isSymbolicLink(project.resolve(kind));
    }

    private static boolean same(Path a, Path b) {
        try {
            return Files.isSameFile(a, b);
        } catch (IOException | RuntimeException e) {
            return false;
        }
    }
}
