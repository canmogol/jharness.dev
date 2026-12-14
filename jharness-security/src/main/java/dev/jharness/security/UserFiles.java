package dev.jharness.agent;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermission;

/**
 * Spec 177 (D-213, F-03): the check every user agent, skill and function file gets before it loads, as hooks, commands,
 * plugins and tools already have: a file or folder that others can write, or that another user owns, could have been
 * changed by someone else, so it is refused with the reason. Group write is not refused (user private groups make it
 * common), as for those.
 */
final class UserFiles {

    private UserFiles() {}

    /** Throws with the reason when another user could have changed {@code paths}: files and the folders they are in. */
    static void check(Path... paths) throws IOException {
        check(System.getProperty("user.name", ""), paths);
    }

    static void check(String me, Path... paths) throws IOException {
        for (Path given : paths) {
            if (given == null || !Files.exists(given, LinkOption.NOFOLLOW_LINKS)) {
                continue;
            }
            // A link's own mode means nothing: what it leads to is checked (the loaders that refuse links say so themselves).
            Path p = given;
            if (Files.isSymbolicLink(given)) {
                if (!Files.exists(given)) {
                    continue;
                }
                p = given.toRealPath();
            }
            try {
                if (Files.getPosixFilePermissions(p, LinkOption.NOFOLLOW_LINKS).contains(PosixFilePermission.OTHERS_WRITE)) {
                    throw new IOException("others can write it or its folder; run chmod o-w on them");
                }
                String owner = Files.getOwner(p, LinkOption.NOFOLLOW_LINKS).getName();
                if (!me.isBlank() && !me.equals("?") && !owner.equals(me)) {
                    throw new IOException(p.getFileName() + " belongs to " + owner + ", not you; only your own files load: run chown on it");
                }
            } catch (UnsupportedOperationException e) {
                // No POSIX permissions here (not Linux or macOS): nothing more to check.
            }
        }
    }

    /** What a folder of user files looks like for change detection: its mode, so a chmod reloads it. */
    static String mode(Path p) {
        try {
            return java.nio.file.attribute.PosixFilePermissions.toString(Files.getPosixFilePermissions(p, LinkOption.NOFOLLOW_LINKS));
        } catch (IOException | UnsupportedOperationException e) {
            return "?";
        }
    }
}
