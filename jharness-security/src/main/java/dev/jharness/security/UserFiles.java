package dev.jharness.security;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermission;
import java.nio.file.attribute.PosixFilePermissions;

/**
 * The one check every user extension file gets before it loads (spec 177 for agents, skills and functions; spec 179, D-215,
 * for hooks, commands, plugins, tool definitions and the status line script): a file or folder that others can write, or
 * that someone other than the user or root owns, could have been changed by another user, so it is refused with the
 * reason. Group write is allowed: shared-group setups and user private groups make it common.
 */
public final class UserFiles {

    /** The refusal for a file or folder others can write, the same for every kind. */
    public static final String OTHERS_CAN_WRITE = "others can write it or its folder; run chmod o-w on them";

    private UserFiles() {}

    /** Throws with the reason when another user could have changed {@code paths}: files and the folders they are in. */
    public static void check(Path... paths) throws IOException {
        check(System.getProperty("user.name", ""), paths);
    }

    /** As {@link #check(Path...)}, for the user {@code me}. Missing paths are skipped. */
    public static void check(String me, Path... paths) throws IOException {
        for (Path given : paths) {
            if (given == null || !Files.exists(given, LinkOption.NOFOLLOW_LINKS)) {
                continue;
            }
            // A link's own mode means nothing: what it leads to is checked (the loaders that refuse links say so
            // themselves).
            Path p = given;
            if (Files.isSymbolicLink(given)) {
                if (!Files.exists(given)) {
                    continue;
                }
                p = given.toRealPath();
            }
            try {
                if (Files.getPosixFilePermissions(p, LinkOption.NOFOLLOW_LINKS)
                        .contains(PosixFilePermission.OTHERS_WRITE)) {
                    throw new IOException(OTHERS_CAN_WRITE);
                }
                String owner = Files.getOwner(p, LinkOption.NOFOLLOW_LINKS).getName();
                if (!me.isBlank() && !me.equals("?") && !owner.equals(me) && !owner.equals("root")) {
                    throw new IOException(p.getFileName() + " belongs to " + owner
                            + ", not you; only files you or root own load: run chown on it");
                }
            } catch (UnsupportedOperationException e) {
                // No POSIX permissions here (not Linux or macOS): nothing more to check.
            }
        }
    }

    /** What a folder of user files looks like for change detection: its mode, so a chmod reloads it. */
    public static String mode(Path p) {
        try {
            return PosixFilePermissions.toString(Files.getPosixFilePermissions(p, LinkOption.NOFOLLOW_LINKS));
        } catch (IOException | UnsupportedOperationException e) {
            return "?";
        }
    }
}
